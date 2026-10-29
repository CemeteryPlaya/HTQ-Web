"""«Новые» задачи, сводка профиля и отметка просмотра (канбан, этап 2, K2.5).

Спека этапа 2 §K2.5, §5 «``test_seen.py``»; решения S2-15, S2-17, S2-29;
мастер-план §3.3, K-28. Признак — ``TaskAssignee.seen_at``: новая строка
исполнителя получает ``now()``, если назначил себя он сам, иначе ``NULL``
(«новая»); смена роли признак не трогает; снятие и перенос уносят строку
вместе с ним. ``is_new`` — только на личной доске и в сводке; ``seen_at``
наружу не отдаётся.

«Сейчас» подменяется через ``monkeypatch`` (S2-29).
"""

from __future__ import annotations

import datetime as dt

import pytest
from django.db import connection
from django.test import Client
from django.test.utils import CaptureQueriesContext
from django.utils import timezone

from apps.tasks.models import AssigneeRole, Status, Task, TaskAssignee

from .helpers import BASE, patch_json, post_json
from .org_fixtures import (ELEVATED, EMP_DEV, EMP_IT, HEAD_IT, OUTSIDER, add_assignee,
                           as_elevated, as_user, make_board, make_org, make_task, make_tasks)

pytestmark = pytest.mark.django_db

#: Потолок числа запросов сводки — измерен при реализации K2.5 (как
#: ``test_boards_api.BOARD_QUERY_CAP``, S2-14): гейт и ``TaskScope`` вместе со
#: счётчиками, двумя выборками карточек, предзагрузкой и гидратацией.
#: Измерено 29.10 (без запросов рубильника сервисов): 21 — личная доска (19)
#: без её выборки карточек, плюс агрегат счётчиков и две выборки по 5.
SUMMARY_QUERY_CAP = 21

COLUMNS = ["backlog", "todo", "in_progress", "in_review", "blocked", "done", "cancelled"]

NOW = dt.datetime(2026, 10, 20, 12, 0, tzinfo=dt.UTC)


@pytest.fixture
def org():
    return make_org()


# ── помощники ────────────────────────────────────────────────────────────

PERSONAL = f"{BASE}/boards/personal"
SUMMARY = f"{BASE}/boards/personal/summary"


def _get(headers, path, **params):
    response = Client().get(path, params, **headers)
    assert response.status_code == 200, response.content
    return response.json()


def _cards(board: dict) -> list[dict]:
    return [card for column in board["columns"] for card in column["cards"]]


def _new_ids(user_id: int, **params) -> set[int]:
    board = _get(as_user(user_id), PERSONAL, **params)
    return {card["id"] for card in _cards(board) if card["is_new"]}


def _is_new(user_id: int, task_id: int) -> bool:
    board = _get(as_user(user_id), PERSONAL)
    return next(card for card in _cards(board) if card["id"] == task_id)["is_new"]


def _summary(headers) -> dict:
    return _get(headers, SUMMARY)


def _seen(user_id: int, task_id: int, *, slash: bool = True):
    path = f"{BASE}/tasks/{task_id}/seen" + ("/" if slash else "")
    return post_json(Client(), path, {}, **as_user(user_id))


def _create(user_id: int, **body):
    response = post_json(Client(), f"{BASE}/tasks/", {"summary": "Новая", **body},
                         **as_user(user_id))
    assert response.status_code == 201, response.content
    return response.json()["id"]


def _seen_at(task_id: int, user_id: int):
    return TaskAssignee.objects.get(task_id=task_id, user_id=user_id).seen_at


def _keys(value) -> set[str]:
    if isinstance(value, dict):
        return set(value) | {k for v in value.values() for k in _keys(v)}
    if isinstance(value, list):
        return {k for v in value for k in _keys(v)}
    return set()


def _now(monkeypatch):
    monkeypatch.setattr(timezone, "now", lambda: NOW)


# ── запись признака (S2-15) ──────────────────────────────────────────────

def test_assigned_by_another_on_create_is_new(org):
    task_id = _create(EMP_IT, assignees=[{"user_id": EMP_DEV, "role": "primary"}])
    assert _seen_at(task_id, EMP_DEV) is None
    assert _is_new(EMP_DEV, task_id) is True
    assert task_id in [card["id"] for card in _summary(as_user(EMP_DEV))["new"]]


def test_self_assigned_on_create_is_not_new(org, monkeypatch):
    _now(monkeypatch)
    task_id = _create(EMP_IT, assignee_id=EMP_IT,
                      assignees=[{"user_id": EMP_DEV, "role": "collaborator"}])
    assert _seen_at(task_id, EMP_IT) == NOW
    assert _seen_at(task_id, EMP_DEV) is None
    assert _is_new(EMP_IT, task_id) is False


def test_claimed_task_is_not_new(org, monkeypatch):
    task = make_task(department_id=org.it.id, status=Status.TODO)
    _now(monkeypatch)
    response = post_json(Client(), f"{BASE}/tasks/{task.pk}/claim/", {}, **as_user(EMP_IT))
    assert response.status_code == 200, response.content
    assert _seen_at(task.pk, EMP_IT) == NOW
    assert _is_new(EMP_IT, task.pk) is False


def test_replace_assignees_marks_only_others_new(org, monkeypatch):
    task = make_task(reporter_id=EMP_IT)
    _now(monkeypatch)
    response = patch_json(Client(), f"{BASE}/tasks/{task.pk}/assignees/",
                          {"assignees": [{"user_id": EMP_IT, "role": "primary"},
                                         {"user_id": EMP_DEV, "role": "collaborator"}]},
                          **as_user(EMP_IT))
    assert response.status_code == 200, response.content
    assert _seen_at(task.pk, EMP_IT) == NOW
    assert _seen_at(task.pk, EMP_DEV) is None


def test_patch_assignee_marks_new_primary(org, monkeypatch):
    task = make_task(reporter_id=EMP_IT)
    client = Client()
    _now(monkeypatch)
    response = patch_json(client, f"{BASE}/tasks/{task.pk}/", {"assignee_id": EMP_DEV},
                          **as_user(EMP_IT))
    assert response.status_code == 200, response.content
    assert _seen_at(task.pk, EMP_DEV) is None

    mine = make_task(reporter_id=EMP_IT)
    response = patch_json(client, f"{BASE}/tasks/{mine.pk}/", {"assignee_id": EMP_IT},
                          **as_user(EMP_IT))
    assert response.status_code == 200, response.content
    assert _seen_at(mine.pk, EMP_IT) == NOW


def test_seen_clears_flag_and_repeat_is_204(org):
    task_id = _create(EMP_IT, assignees=[{"user_id": EMP_DEV, "role": "primary"}])
    first = _seen(EMP_DEV, task_id)
    assert first.status_code == 204, first.content
    assert first.content == b""
    assert _seen_at(task_id, EMP_DEV) is not None
    assert _is_new(EMP_DEV, task_id) is False
    stamp = _seen_at(task_id, EMP_DEV)
    again = _seen(EMP_DEV, task_id, slash=False)
    assert again.status_code == 204
    assert _seen_at(task_id, EMP_DEV) == stamp           # повтор ничего не меняет


def test_seen_does_not_journal(org):
    task_id = _create(EMP_IT, assignees=[{"user_id": EMP_DEV, "role": "primary"}])
    task = Task.objects.get(pk=task_id)
    before = task.activities.count()
    assert _seen(EMP_DEV, task_id).status_code == 204
    assert task.activities.count() == before


def test_seen_by_visible_non_assignee_is_noop_204(org):
    task = make_task(reporter_id=EMP_IT)
    add_assignee(task, EMP_DEV)
    response = _seen(EMP_IT, task.pk)
    assert response.status_code == 204
    assert _seen_at(task.pk, EMP_DEV) is None             # чужая строка не тронута
    assert not TaskAssignee.objects.filter(task=task, user_id=EMP_IT).exists()


def test_seen_on_invisible_task_is_404(org):
    private = make_task(reporter_id=OUTSIDER)
    add_assignee(private, OUTSIDER)
    response = _seen(EMP_IT, private.pk)
    assert response.status_code == 404
    assert _seen_at(private.pk, OUTSIDER) is None


def test_removed_and_reassigned_is_new_again(org):
    task = make_task(reporter_id=EMP_IT)
    add_assignee(task, EMP_DEV, AssigneeRole.COLLABORATOR)
    assert _seen(EMP_DEV, task.pk).status_code == 204
    client = Client()
    path = f"{BASE}/tasks/{task.pk}/assignees/"
    assert patch_json(client, path, {"assignees": []}, **as_user(EMP_IT)).status_code == 200
    assert patch_json(client, path, {"assignees": [{"user_id": EMP_DEV}]},
                      **as_user(EMP_IT)).status_code == 200
    assert _seen_at(task.pk, EMP_DEV) is None
    assert _is_new(EMP_DEV, task.pk) is True


@pytest.mark.parametrize("seen", [False, True])
def test_role_change_keeps_flag(org, seen):
    """collaborator → primary — и через ``assignees``, и через ``assignee_id``
    (``_sync_primary_assignee``): строка та же, признак не меняется."""
    client = Client()
    for via in ("assignees", "assignee_id"):
        task = make_task(reporter_id=EMP_IT)
        add_assignee(task, EMP_DEV, AssigneeRole.COLLABORATOR)
        if seen:
            assert _seen(EMP_DEV, task.pk).status_code == 204
        before = _seen_at(task.pk, EMP_DEV)
        if via == "assignees":
            response = patch_json(client, f"{BASE}/tasks/{task.pk}/assignees/",
                                  {"assignees": [{"user_id": EMP_DEV, "role": "primary"}]},
                                  **as_user(EMP_IT))
        else:
            response = patch_json(client, f"{BASE}/tasks/{task.pk}/",
                                  {"assignee_id": EMP_DEV}, **as_user(EMP_IT))
        assert response.status_code == 200, response.content
        row = TaskAssignee.objects.get(task=task, user_id=EMP_DEV)
        assert row.role == "primary"
        assert row.seen_at == before
        assert _is_new(EMP_DEV, task.pk) is (not seen)


def test_transfer_removes_flag_with_assignee(org):
    task = make_task(department_id=org.dev.id, reporter_id=HEAD_IT, assignee_id=EMP_DEV)
    add_assignee(task, EMP_DEV)
    assert task.pk in _new_ids(EMP_DEV)
    response = post_json(Client(), f"{BASE}/tasks/{task.pk}/transfer/",
                         {"department_id": org.ops.id}, **as_user(HEAD_IT))
    assert response.status_code == 200, response.content
    assert not TaskAssignee.objects.filter(task=task).exists()
    assert task.pk not in _new_ids(EMP_DEV)
    assert task.pk not in [card["id"] for card in _summary(as_user(EMP_DEV))["new"]]


# ── чтение признака ──────────────────────────────────────────────────────

def test_is_new_false_on_department_and_project_boards(org):
    project = make_board("П-N1", department=org.it)
    task = make_task(department_id=org.it.id, project=project, reporter_id=HEAD_IT)
    add_assignee(task, EMP_IT)
    assert _is_new(EMP_IT, task.pk) is True
    for path in (f"{BASE}/boards/departments/{org.it.id}", f"{BASE}/boards/projects/{project.pk}"):
        board = _get(as_user(EMP_IT), path)
        assert next(c for c in _cards(board) if c["id"] == task.pk)["is_new"] is False


def test_new_filter_returns_only_new(org):
    fresh = make_task(reporter_id=HEAD_IT)
    add_assignee(fresh, EMP_IT)
    seen = make_task(reporter_id=HEAD_IT)
    add_assignee(seen, EMP_IT)
    assert _seen(EMP_IT, seen.pk).status_code == 204
    own = make_task(reporter_id=EMP_IT)                    # участие без строки исполнителя
    board = _get(as_user(EMP_IT), PERSONAL, new="1")
    assert {card["id"] for card in _cards(board)} == {fresh.pk}
    assert all(card["is_new"] for card in _cards(board))
    everything = {card["id"] for card in _cards(_get(as_user(EMP_IT), PERSONAL, new="0"))}
    assert {fresh.pk, seen.pk, own.pk} <= everything


def test_new_is_only_for_own_row(org):
    """Чужая непросмотренная строка не делает задачу «новой» для участника."""
    task = make_task(reporter_id=EMP_IT)
    add_assignee(task, EMP_DEV)
    assert _is_new(EMP_IT, task.pk) is False
    assert _is_new(EMP_DEV, task.pk) is True


def test_seen_at_is_not_exposed(org):
    task = make_task(reporter_id=HEAD_IT)
    add_assignee(task, EMP_IT)
    detail = Client().get(f"{BASE}/tasks/{task.pk}/", **as_user(EMP_IT))
    assert detail.status_code == 200
    assert "seen_at" not in _keys(detail.json())
    assert "seen_at" not in _keys(_get(as_user(EMP_IT), PERSONAL))
    summary = _summary(as_user(EMP_IT))
    assert not {"seen_at", "rank", "card_rank"} & _keys(summary)


# ── сводка профиля ───────────────────────────────────────────────────────

def test_summary_shape(org):
    summary = _summary(as_user(EMP_IT))
    assert set(summary) == {"new", "new_count", "upcoming", "columns", "overdue_count"}
    assert [c["status"] for c in summary["columns"]] == COLUMNS
    assert summary["new"] == [] and summary["upcoming"] == []
    assert summary["new_count"] == 0 and summary["overdue_count"] == 0


def test_summary_new_order_and_limit(org):
    base = dt.datetime(2026, 10, 1, 9, 0, tzinfo=dt.UTC)
    tasks = make_tasks(7, reporter_id=HEAD_IT, status=Status.TODO)
    stamps = [base + dt.timedelta(hours=h) for h in (1, 5, 3, 5, 2, 4, 0)]
    for task, stamp in zip(tasks, stamps):
        add_assignee(task, EMP_IT)
        TaskAssignee.objects.filter(task=task, user_id=EMP_IT).update(assigned_at=stamp)
    expected = [t.pk for t, _ in sorted(zip(tasks, stamps), key=lambda p: (p[1], p[0].pk),
                                        reverse=True)][:5]
    summary = _summary(as_user(EMP_IT))
    assert [card["id"] for card in summary["new"]] == expected
    assert summary["new_count"] == 7
    assert all(card["is_new"] for card in summary["new"])


def test_summary_upcoming_order_statuses_and_limit(org):
    created = dt.datetime(2026, 10, 1, 9, 0, tzinfo=dt.UTC)
    d1, d2 = dt.date(2026, 10, 25), dt.date(2026, 10, 27)
    plan = [  # (статус, срок, сдвиг created_at в часах)
        (Status.TODO, d2, 0),
        (Status.IN_PROGRESS, d1, 0),
        (Status.IN_REVIEW, d1, 2),          # тот же срок, создана позже — выше
        (Status.TODO, None, 5),             # без срока — в конце
        (Status.TODO, d2, 0),               # равные срок и created_at — выше по id
        (Status.TODO, None, 1),
        (Status.BACKLOG, dt.date(2026, 10, 2), 0),
        (Status.BLOCKED, dt.date(2026, 10, 2), 0),
        (Status.DONE, dt.date(2026, 10, 2), 0),
        (Status.CANCELLED, dt.date(2026, 10, 2), 0),
    ]
    tasks = []
    for status, due, hours in plan:
        task = make_task(reporter_id=EMP_IT, status=status, due_date=due,
                         completed_at=timezone.now() if status in ("done", "cancelled") else None)
        Task.objects.filter(pk=task.pk).update(created_at=created + dt.timedelta(hours=hours))
        tasks.append(task)
    t = [task.pk for task in tasks]
    summary = _summary(as_user(EMP_IT))
    assert [card["id"] for card in summary["upcoming"]] == [t[2], t[1], t[4], t[0], t[3]]
    assert all(card["status"] in ("todo", "in_progress", "in_review")
               for card in summary["upcoming"])


def test_summary_counts_match_personal_board(org, monkeypatch):
    monkeypatch.setattr(timezone, "localdate", lambda *a, **k: dt.date(2026, 10, 20))
    for status in (Status.BACKLOG, Status.TODO, Status.TODO, Status.IN_PROGRESS,
                   Status.BLOCKED):
        make_task(reporter_id=EMP_IT, status=status)
    make_task(reporter_id=EMP_IT, status=Status.TODO, due_date=dt.date(2026, 10, 19))
    make_task(assignee_id=EMP_IT, status=Status.IN_REVIEW, due_date=dt.date(2026, 10, 1))
    make_task(reporter_id=EMP_IT, status=Status.DONE, due_date=dt.date(2026, 10, 1),
              completed_at=timezone.now())
    make_task(reporter_id=EMP_IT, status=Status.DONE,
              completed_at=timezone.now() - dt.timedelta(days=40))     # вне окна доски
    make_task(reporter_id=OUTSIDER, status=Status.TODO)                # не участие
    headers = as_user(EMP_IT)
    board = _get(headers, PERSONAL)
    summary = _summary(headers)
    assert summary["columns"] == [{"status": c["status"], "count": c["count"]}
                                  for c in board["columns"]]
    overdue = _get(headers, PERSONAL, due="overdue")
    assert summary["overdue_count"] == sum(c["count"] for c in overdue["columns"]) == 2
    new_board = _get(headers, PERSONAL, new="1")
    assert summary["new_count"] == sum(c["count"] for c in new_board["columns"])


def test_summary_cards_are_light_board_cards(org):
    task = make_task(reporter_id=HEAD_IT, status=Status.TODO, due_date=dt.date(2026, 11, 1))
    add_assignee(task, EMP_IT)
    summary = _summary(as_user(EMP_IT))
    board_card = next(c for c in _cards(_get(as_user(EMP_IT), PERSONAL)) if c["id"] == task.pk)
    assert summary["new"] == [board_card]
    assert summary["upcoming"] == [board_card]
    assert board_card["my_role"] == "assignee"


def test_elevated_gets_own_summary(org):
    foreign = make_task(reporter_id=HEAD_IT, status=Status.TODO)
    add_assignee(foreign, EMP_IT)
    mine = make_task(reporter_id=HEAD_IT, status=Status.TODO)
    add_assignee(mine, ELEVATED)
    summary = _summary(as_elevated())
    assert [card["id"] for card in summary["new"]] == [mine.pk]
    assert [card["id"] for card in summary["upcoming"]] == [mine.pk]
    assert summary["new_count"] == 1
    assert sum(c["count"] for c in summary["columns"]) == 1


def test_summary_ignores_foreign_owner_params(org):
    foreign = make_task(reporter_id=HEAD_IT)
    add_assignee(foreign, EMP_DEV)
    summary = _get(as_user(EMP_IT), SUMMARY, user_id=EMP_DEV, board_id=EMP_DEV)
    assert summary["new_count"] == 0 and summary["new"] == []


# ── число запросов ───────────────────────────────────────────────────────

def _rich(n: int, org) -> None:
    tasks = make_tasks(n, department_id=org.it.id, reporter_id=HEAD_IT, assignee_id=EMP_IT,
                       status=Status.TODO, due_date=dt.date(2026, 11, 1))
    TaskAssignee.objects.bulk_create(
        [TaskAssignee(task=t, user_id=EMP_IT, role=AssigneeRole.PRIMARY) for t in tasks])


#: Таблицы платформы за кэшем на 5 с (рубильник сервисов, резолв компании
#: запроса): истечёт кэш между замерами — лишние запросы, к сводке не
#: относящиеся. Их не считаем.
_TTL_CACHED = ("core_service_status", '"companies_')


def _counted(context) -> int:
    return sum(1 for q in context.captured_queries
               if not any(table in q["sql"] for table in _TTL_CACHED))


def test_summary_query_count_flat(org):
    headers = as_user(EMP_IT)
    client = Client()
    _rich(5, org)
    assert client.get(SUMMARY, **headers).status_code == 200          # разогрев
    with CaptureQueriesContext(connection) as small:
        assert client.get(SUMMARY, **headers).status_code == 200
    _rich(145, org)
    with CaptureQueriesContext(connection) as large:
        response = client.get(SUMMARY, **headers)
    assert response.json()["new_count"] == 150
    assert len(response.json()["new"]) == 5
    assert _counted(large) == _counted(small), (_counted(small), _counted(large))
    assert _counted(small) <= SUMMARY_QUERY_CAP, _counted(small)
