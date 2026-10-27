"""Ранги карточек в БД и замок доски (канбан K2.1, спека §K2.1, §5, S2-02, S2-04).

``column_order`` — полный порядок колонки доски (без видимости вызывающего),
``materialize_through`` — ранги только неранжированной части до якоря,
``rebalance`` — равномерные ранги с сохранением порядка, ``place`` — вставка
или перезапись, ``lock_board`` — двухаргументный ``pg_advisory_xact_lock``.
"""

from __future__ import annotations

from datetime import timedelta

import pytest
from django.db import connection, transaction
from django.db.models import Q
from django.test import Client
from django.test.utils import CaptureQueriesContext
from django.utils import timezone

from apps.tasks.models import BoardCardRank, BoardKind, Status, Task
from apps.tasks.services import board_rank
from htqweb.tenancy.context import reset_company, set_company

from .helpers import BASE, patch_json, post_json
from .org_fixtures import EMP_IT, HEAD_IT, as_user, make_org, make_task

pytestmark = pytest.mark.django_db

DEPT = 900
KIND = BoardKind.DEPARTMENT


def _column(n: int, *, status=Status.TODO, department_id=DEPT) -> list[Task]:
    """``n`` задач колонки; первая — самая новая (порядок «новые выше»)."""
    tasks = [make_task(department_id=department_id, status=status) for _ in range(n)]
    base = timezone.now()
    for i, task in enumerate(tasks):
        Task.objects.filter(pk=task.pk).update(created_at=base - timedelta(minutes=i))
    return tasks


def _order(status=Status.TODO):
    return board_rank.column_order(KIND, DEPT, status, Q(department_id=DEPT))


def _ranks() -> dict[int, str]:
    return dict(BoardCardRank.objects.filter(board_kind=KIND, board_id=DEPT)
                .values_list("task_id", "rank"))


# ── column_order ────────────────────────────────────────────────────────────

def test_column_order_ranked_first_then_newest():
    tasks = _column(4)
    board_rank.place(KIND, DEPT, tasks[3].pk, "V")
    board_rank.place(KIND, DEPT, tasks[2].pk, "A")
    order = _order()
    assert order == [(tasks[2].pk, "A"), (tasks[3].pk, "V"),
                     (tasks[0].pk, None), (tasks[1].pk, None)]


def test_column_order_sorts_ranks_bytewise():
    """Коллация ``"C"``: цифры < заглавные < строчные (в языковой — иначе)."""
    tasks = _column(4)
    for task, rank in zip(tasks, ["b", "Z", "9", "a"]):
        board_rank.place(KIND, DEPT, task.pk, rank)
    assert [r for _, r in _order()] == ["9", "Z", "a", "b"]


def test_column_order_ties_on_created_at_by_id_desc():
    tasks = _column(3)
    Task.objects.filter(pk__in=[t.pk for t in tasks]).update(created_at=timezone.now())
    assert [tid for tid, _ in _order()] == sorted((t.pk for t in tasks), reverse=True)


def test_column_order_filters_status_deleted_and_board():
    keep = _column(1)[0]
    make_task(department_id=DEPT, status=Status.IN_PROGRESS)
    make_task(department_id=DEPT, status=Status.TODO, is_deleted=True)
    make_task(department_id=DEPT + 1, status=Status.TODO)
    assert _order() == [(keep.pk, None)]


def test_column_order_ignores_ranks_of_other_boards():
    task = _column(1)[0]
    BoardCardRank.objects.create(board_kind=KIND, board_id=DEPT + 1, task=task, rank="V")
    BoardCardRank.objects.create(board_kind=BoardKind.PROJECT, board_id=DEPT, task=task, rank="A")
    assert _order() == [(task.pk, None)]


def test_column_order_done_window_is_thirty_days():
    now = timezone.now()
    fresh = make_task(department_id=DEPT, status=Status.DONE,
                      completed_at=now - timedelta(days=29))
    make_task(department_id=DEPT, status=Status.DONE, completed_at=now - timedelta(days=31))
    make_task(department_id=DEPT, status=Status.DONE, completed_at=None)
    cancelled = make_task(department_id=DEPT, status=Status.CANCELLED,
                          completed_at=now - timedelta(days=1))
    assert [tid for tid, _ in _order(Status.DONE)] == [fresh.pk]
    assert [tid for tid, _ in _order(Status.CANCELLED)] == [cancelled.pk]


# ── materialize_through ────────────────────────────────────────────────────

def test_materialize_ranks_only_up_to_anchor():
    tasks = _column(5)
    order = board_rank.materialize_through(KIND, DEPT, _order(), 2)
    ranks = _ranks()
    assert set(ranks) == {tasks[0].pk, tasks[1].pk, tasks[2].pk}
    assert ranks[tasks[0].pk] < ranks[tasks[1].pk] < ranks[tasks[2].pk]
    assert [tid for tid, _ in order] == [t.pk for t in tasks]
    assert [r for _, r in order[3:]] == [None, None]
    assert _order() == order


def test_materialize_keeps_existing_ranks_and_goes_after_them():
    tasks = _column(5)
    board_rank.place(KIND, DEPT, tasks[4].pk, "A")
    board_rank.place(KIND, DEPT, tasks[3].pk, "B")
    before = _order()          # A, B, затем неранжированные 0, 1, 2
    order = board_rank.materialize_through(KIND, DEPT, before, 3)
    ranks = _ranks()
    assert ranks[tasks[4].pk] == "A" and ranks[tasks[3].pk] == "B"
    assert set(ranks) == {tasks[4].pk, tasks[3].pk, tasks[0].pk, tasks[1].pk}
    assert "B" < ranks[tasks[0].pk] < ranks[tasks[1].pk]
    assert [tid for tid, _ in order] == [tid for tid, _ in before]
    assert _order() == order


def test_materialize_before_unranked_part_is_noop():
    tasks = _column(3)
    board_rank.place(KIND, DEPT, tasks[2].pk, "V")
    before = _order()
    assert board_rank.materialize_through(KIND, DEPT, before, 0) == before
    assert board_rank.materialize_through(KIND, DEPT, before, -1) == before
    assert set(_ranks()) == {tasks[2].pk}


# ── rebalance / place ──────────────────────────────────────────────────────

def test_rebalance_keeps_order_and_evens_length():
    tasks = _column(4)
    board_rank.place(KIND, DEPT, tasks[0].pk, "V")
    board_rank.place(KIND, DEPT, tasks[1].pk, "V")            # равные ранги
    board_rank.place(KIND, DEPT, tasks[2].pk, "V" + "1" * 40)
    before = _order()
    order = board_rank.rebalance(KIND, DEPT, before)
    assert [tid for tid, _ in order] == [tid for tid, _ in before]
    new_ranks = [r for _, r in order]
    assert new_ranks == sorted(new_ranks) and len(set(new_ranks)) == 4
    assert len({len(r) for r in new_ranks}) == 1
    assert _order() == order


def test_place_inserts_and_overwrites():
    task = _column(1)[0]
    board_rank.place(KIND, DEPT, task.pk, "V")
    assert _ranks() == {task.pk: "V"}
    BoardCardRank.objects.update(updated_at=timezone.now() - timedelta(days=1))
    board_rank.place(KIND, DEPT, task.pk, "W")
    assert _ranks() == {task.pk: "W"}
    row = BoardCardRank.objects.get()
    assert row.updated_at > timezone.now() - timedelta(minutes=1)
    assert BoardCardRank.objects.count() == 1


# ── lock_board ─────────────────────────────────────────────────────────────

def _lock_sql(kind, board_id) -> str:
    with CaptureQueriesContext(connection) as ctx:
        board_rank.lock_board(kind, board_id)
    [query] = ctx.captured_queries
    return query["sql"]


def test_lock_board_uses_two_argument_form():
    sql = _lock_sql(BoardKind.DEPARTMENT, 12)
    assert "pg_advisory_xact_lock(" in sql
    assert str(board_rank.LOCK_NAMESPACE) in sql
    assert "hashtext(" in sql
    assert "public:department:12" in sql


def test_lock_board_key_carries_company_schema():
    token = set_company("t-kanban")
    try:
        sql = _lock_sql(BoardKind.PERSONAL, 5)
    finally:
        reset_company(token)
    assert "co_t_kanban:personal:5" in sql


@pytest.mark.django_db(transaction=True)
def test_lock_board_outside_transaction_is_an_error():
    assert not transaction.get_connection().in_atomic_block
    with pytest.raises(RuntimeError):
        board_rank.lock_board(BoardKind.PROJECT, 1)
    with pytest.raises(RuntimeError):
        board_rank.place(BoardKind.PROJECT, 1, 1, "V")
    with pytest.raises(RuntimeError):
        board_rank.materialize_through(BoardKind.PROJECT, 1, [(1, None)], 0)


# ── FOR NO KEY UPDATE (S2-22) ──────────────────────────────────────────────

def _task_row_locks(ctx) -> list[str]:
    return [q["sql"] for q in ctx.captured_queries
            if '"tasks_task"' in q["sql"] and " FOR " in q["sql"]]


@pytest.mark.parametrize("action", ["patch", "claim", "transfer"])
def test_task_row_lock_is_for_no_key_update(action):
    """С FOR UPDATE вставка рангов (FOR KEY SHARE по FK) ждала бы правку задачи."""
    org = make_org()
    task = make_task(department_id=org.it.id, status=Status.TODO, reporter_id=HEAD_IT)
    client = Client()
    with CaptureQueriesContext(connection) as ctx:
        if action == "patch":
            response = patch_json(client, f"{BASE}/tasks/{task.pk}/", {"summary": "x"},
                                  **as_user(HEAD_IT))
        elif action == "claim":
            response = post_json(client, f"{BASE}/tasks/{task.pk}/claim/", {},
                                 **as_user(EMP_IT))
        else:
            response = post_json(client, f"{BASE}/tasks/{task.pk}/transfer/",
                                 {"department_id": org.ops.id}, **as_user(HEAD_IT))
    assert response.status_code == 200, response.content
    locks = _task_row_locks(ctx)
    assert locks, "строка задачи не блокировалась"
    assert all("FOR NO KEY UPDATE" in sql for sql in locks), locks
