"""``TaskAssignee.seen_at`` (tasks/0029, канбан K2.5, спека этапа 2 §2).

Признак «новая задача» — непросмотренная строка исполнителя. Ключевое —
заполнение: всем строкам, существовавшим до миграции, ``seen_at =
assigned_at``, иначе после выкатки все старые задачи у всех стали бы
«новыми». Строки, которые старый код вставляет без столбца, — ``NULL``
(принято спекой §2: окно — минуты). Частичный индекс — по непросмотренным.

Тот же приём, что у ``etl_task``: обобщённый перенос столбец ``seen_at`` не
знает, поэтому перенесённые строки исполнителей получают ``seen_at =
assigned_at`` отдельным шагом.

``transaction=True`` — миграции это DDL; в ``finally`` схема возвращается на
последнюю миграцию аппки (приём ``test_migration_0027.py``).
"""

from __future__ import annotations

import datetime as dt
from contextlib import contextmanager
from io import StringIO

import pytest
from django.core.management import call_command
from django.db import connection
from django.db.migrations.executor import MigrationExecutor

from apps.tasks.management.commands import etl_task
from apps.tasks.models import Task, TaskAssignee

BEFORE = ("tasks", "0028_board_card_rank")
AFTER = ("tasks", "0029_assignee_seen_at")

UTC = dt.timezone.utc


def _migrate(target):
    executor = MigrationExecutor(connection)
    executor.loader.build_graph()
    executor.migrate([target])
    executor.loader.build_graph()
    return executor.loader.project_state([target]).apps


@pytest.fixture
def at_0028():
    try:
        yield _migrate(BEFORE)
    finally:
        executor = MigrationExecutor(connection)
        executor.loader.build_graph()
        executor.migrate(
            [key for key in executor.loader.graph.leaf_nodes() if key[0] == "tasks"]
        )


def _task(apps, key: str):
    return apps.get_model("tasks", "Task").objects.create(key=key, summary=key)


@pytest.mark.django_db(transaction=True)
def test_existing_rows_are_not_new(at_0028):
    Assignee = at_0028.get_model("tasks", "TaskAssignee")
    old = dt.datetime(2026, 3, 1, 9, 30, tzinfo=UTC)
    row = Assignee.objects.create(task=_task(at_0028, "MIG29-1"), user_id=11)
    Assignee.objects.filter(pk=row.pk).update(assigned_at=old)

    apps = _migrate(AFTER)
    seen = apps.get_model("tasks", "TaskAssignee").objects.get(pk=row.pk).seen_at
    assert seen == old


@pytest.mark.django_db(transaction=True)
def test_insert_without_seen_at_is_null(at_0028):
    """Старый код не знает о ``seen_at`` — вставка без столбца даёт ``NULL``."""
    apps = _migrate(AFTER)
    task = _task(apps, "MIG29-2")
    with connection.cursor() as cursor:
        cursor.execute(
            "INSERT INTO tasks_taskassignee (task_id, user_id, role) VALUES (%s, %s, %s)",
            [task.id, 12, "collaborator"])
        cursor.execute(
            "SELECT seen_at FROM tasks_taskassignee WHERE task_id = %s", [task.id])
        assert cursor.fetchone() == (None,)


@pytest.mark.django_db(transaction=True)
def test_partial_index_on_unseen(at_0028):
    _migrate(AFTER)
    with connection.cursor() as cursor:
        cursor.execute(
            "SELECT indexdef FROM pg_indexes "
            "WHERE tablename = 'tasks_taskassignee' AND indexname = 'ix_task_assignee_unseen'")
        row = cursor.fetchone()
    assert row is not None
    assert "(user_id)" in row[0]
    assert "WHERE (seen_at IS NULL)" in row[0]


# ── etl_task ─────────────────────────────────────────────────────────────

class _Legacy:
    """Курсор legacy-копии (``RealDictCursor``-строки) — ровно те запросы,
    что делает ``etl_task._load``: есть ли таблица, её колонки, строки."""

    def __init__(self, tables: dict[str, list[dict]]):
        self.tables = tables
        self._result: list[dict] = []

    def execute(self, sql, params=None):
        if "information_schema.tables" in sql:
            self._result = [{"exists": 1}] if params[1] in self.tables else []
        elif "information_schema.columns" in sql:
            self._result = [{"column_name": c} for c in self.tables[params[1]][0]]
        else:
            name = sql.split('"public"."')[1].split('"')[0]
            self._result = list(self.tables[name])

    def fetchone(self):
        return self._result[0] if self._result else None

    def fetchall(self):
        return self._result


@pytest.mark.django_db
def test_etl_moved_assignees_are_not_new(monkeypatch):
    task = Task.objects.create(key="ETL29-1", summary="перенос")
    fresh = TaskAssignee.objects.create(task=task, user_id=99)      # новая — не трогать
    old = dt.datetime(2026, 2, 3, 4, 5, 6, tzinfo=UTC)
    legacy = {"task_assignees": [{"id": fresh.pk + 100, "task_id": task.pk, "user_id": 77,
                                  "role": "primary", "assigned_at": old}]}

    @contextmanager
    def cursor(dsn):
        yield _Legacy(legacy)

    monkeypatch.setattr(etl_task, "legacy_cursor", cursor)
    monkeypatch.setattr(etl_task, "_reset_sequence", lambda model: None)
    call_command("etl_task", source_dsn="legacy", stdout=StringIO())

    moved = TaskAssignee.objects.get(pk=fresh.pk + 100)
    assert moved.assigned_at == old
    assert moved.seen_at == old
    fresh.refresh_from_db()
    assert fresh.seen_at is None
