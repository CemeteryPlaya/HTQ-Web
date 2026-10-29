"""Чтение досок: личная, отдела и проекта (канбан, этап 2, K2.2).

Спека этапа 2 §1, §K2.2, §5 «``test_boards_api.py``»; решения S2-01, S2-03,
S2-07…S2-14, S2-18, S2-19, S2-26. Доска — запрос (K-01): набор карточек
личной — участие, отдела — поддерево, проекта — задачи доски с видимостью
вызывающего. Ранг наружу не отдаётся; флаги ``can`` — те же функции, что
проверяют ручки, поэтому сверяются с настоящим ``PATCH status``.

«Сегодня»/«сейчас» подменяются через ``monkeypatch`` (S2-29).
"""

from __future__ import annotations

import datetime as dt

import pytest
from django.db import connection
from django.test import Client
from django.test.utils import CaptureQueriesContext
from django.utils import timezone

from apps.tasks.models import (AssigneeRole, BoardCardRank, BoardKind, DepartmentLinkKind,
                               Status, Task, TaskAssignee, TaskAttachment, TaskComment,
                               TaskDelegate, TaskDepartmentLink, TaskWatcher)

from .helpers import BASE, patch_json
from .org_fixtures import (ELEVATED, EMP_DEV, EMP_IT, GD, HEAD_IT, OD, OUTSIDER, PM, TD,
                           add_assignee, add_attachment, add_comment, add_delegate,
                           add_watcher, as_elevated, as_user, make_board, make_label,
                           make_org, make_task, make_tasks)

pytestmark = pytest.mark.django_db

#: Потолок числа запросов одной доски — измерен при реализации K2.2 (S2-14):
#: гейт и ``TaskScope`` вместе с выборкой, предзагрузкой, счётчиками и
#: гидратацией. Растёт только вместе с осознанной правкой сборки доски.
#: Измерено 27.10 (без запросов рубильника сервисов): личная — 19, проекта —
#: 20, отдела — 23 (поддерево и имя отдела доски, проверка «отдел действует»
#: для ``can.create_statuses``).
BOARD_QUERY_CAP = 23

COLUMNS = ["backlog", "todo", "in_progress", "in_review", "blocked", "done", "cancelled"]

TODAY = dt.date(2026, 10, 20)
NOW = dt.datetime(2026, 10, 20, 12, 0, tzinfo=dt.UTC)


@pytest.fixture
def org():
    return make_org()


# ── помощники ────────────────────────────────────────────────────────────

def _path(kind: str, board_id=None) -> str:
    if kind == "personal":
        return f"{BASE}/boards/personal"
    if kind == "department":
        return f"{BASE}/boards/departments/{board_id}"
    return f"{BASE}/boards/projects/{board_id}"


def _get(headers, path, **params):
    return Client().get(path, params, **headers)


def _board(headers, path, **params) -> dict:
    response = _get(headers, path, **params)
    assert response.status_code == 200, response.content
    return response.json()


def _cards(board: dict) -> list[dict]:
    return [card for column in board["columns"] for card in column["cards"]]


def _ids(board: dict) -> set[int]:
    return {card["id"] for card in _cards(board)}


def _card(board: dict, task_id: int) -> dict:
    return next(card for card in _cards(board) if card["id"] == task_id)


def _column(board: dict, status: str) -> dict:
    return next(column for column in board["columns"] if column["status"] == status)


def _code(response) -> str | None:
    return response.json().get("code")


def _keys(value) -> set[str]:
    """Все ключи словарей ответа на любой глубине."""
    if isinstance(value, dict):
        return set(value) | {k for v in value.values() for k in _keys(v)}
    if isinstance(value, list):
        return {k for v in value for k in _keys(v)}
    return set()


def _hr_off(monkeypatch):
    from apps.core import services as core_services

    real = core_services.service_status
    monkeypatch.setattr(core_services, "service_status",
                        lambda name: (False, "выключено") if name == "hr" else real(name))


def _today(monkeypatch):
    monkeypatch.setattr(timezone, "localdate", lambda *args, **kwargs: TODAY)


def _now(monkeypatch):
    monkeypatch.setattr(timezone, "now", lambda: NOW)


# ── личная доска ─────────────────────────────────────────────────────────

ROLE_SETUPS = {
    "assignee": lambda: make_task(assignee_id=EMP_IT),
    "assignee_row": lambda: _with(make_task(), add_assignee, EMP_IT, AssigneeRole.COLLABORATOR),
    "supervisor": lambda: make_task(supervisor_id=EMP_IT),
    "reporter": lambda: make_task(reporter_id=EMP_IT),
    "delegate": lambda: _with(make_task(), add_delegate, EMP_IT),
    "watcher": lambda: _with(make_task(), add_watcher, EMP_IT),
}
EXPECTED_ROLE = {"assignee": "assignee", "assignee_row": "assignee",
                 "supervisor": "supervisor", "reporter": "reporter",
                 "delegate": "delegate", "watcher": "watcher"}


def _with(task, adder, *args):
    adder(task, *args)
    return task


@pytest.mark.parametrize("setup", list(ROLE_SETUPS))
def test_personal_board_shows_participation_with_my_role(org, setup):
    task = ROLE_SETUPS[setup]()
    board = _board(as_user(EMP_IT), _path("personal"))
    assert _card(board, task.pk)["my_role"] == EXPECTED_ROLE[setup]


def test_personal_my_role_is_the_senior_role(org):
    task = make_task(reporter_id=EMP_IT, supervisor_id=EMP_IT)
    add_watcher(task, EMP_IT)
    board = _board(as_user(EMP_IT), _path("personal"))
    assert _card(board, task.pk)["my_role"] == "supervisor"


def test_personal_board_skips_colleague_department_task(org):
    task = make_task(department_id=org.it.id, reporter_id=OUTSIDER)
    board = _board(as_user(EMP_IT), _path("personal"))
    assert task.pk not in _ids(board)


def test_personal_board_ignores_foreign_owner_params(org):
    foreign = make_task(reporter_id=OUTSIDER)
    own = make_task(reporter_id=EMP_IT)
    board = _board(as_user(EMP_IT), _path("personal"),
                   user_id=OUTSIDER, board_id=OUTSIDER, id=OUTSIDER)
    assert _ids(board) == {own.pk}, foreign.pk


def test_elevated_personal_board_is_his_own(org):
    someone = make_task(reporter_id=EMP_IT)
    own = make_task(reporter_id=ELEVATED)
    board = _board(as_elevated(), _path("personal"), user_id=EMP_IT)
    assert _ids(board) == {own.pk}, someone.pk


def test_personal_board_header(org):
    board = _board(as_user(EMP_IT), _path("personal"))
    assert board["board"] == {"kind": "personal", "id": None, "title": None,
                              "background": {"type": "gradient", "value": "neutral"}}


def test_cards_on_other_boards_are_not_new(org):
    """``is_new`` — признак личной доски (K2.5); на досках отделов и
    проектов — всегда ``false``."""
    task = make_task(department_id=org.it.id, assignee_id=EMP_IT)
    board = _board(as_user(EMP_IT), _path("department", org.it.id))
    assert _card(board, task.pk)["is_new"] is False


@pytest.mark.parametrize("user", [OD, GD, TD, PM, HEAD_IT, EMP_IT])
def test_foreign_personal_task_is_on_no_board(org, user):
    """Чужая личная задача (без проекта, отдела и связей) не попадает ни на
    одну доску, которую вызывающий может открыть (мастер-план §5.4)."""
    make_board("П-B0", members=(PM,), department=org.it, owner_id=PM)
    private = make_task(reporter_id=OUTSIDER, assignee_id=OUTSIDER)
    headers = as_user(user)
    listing = _board(headers, f"{BASE}/boards/")
    paths = ([_path("personal")]
             + [_path("department", d["id"]) for d in listing["departments"]]
             + [_path("project", p["id"]) for p in listing["projects"]])
    seen = [path for path in paths if private.pk in _ids(_board(headers, path, done_days=0))]
    assert seen == []


# ── доска отдела ─────────────────────────────────────────────────────────

def test_department_board_includes_subtree(org):
    task = make_task(department_id=org.dev.id, assignee_id=EMP_DEV)
    board = _board(as_user(EMP_IT), _path("department", org.it.id))
    assert task.pk in _ids(board)


def _relation_task(org, kind: str):
    if kind == "own":
        return make_task(department_id=org.dev.id)
    task = make_task(department_id=org.ops.id)
    link = DepartmentLinkKind.MEMBER if kind == "linked" else DepartmentLinkKind.ORIGIN
    TaskDepartmentLink.objects.create(task=task, department_id=org.it.id, kind=link)
    return task


@pytest.mark.parametrize("kind", ["own", "linked", "sent"])
def test_department_board_relation(org, kind):
    task = _relation_task(org, kind)
    board = _board(as_user(EMP_IT), _path("department", org.it.id))
    assert _card(board, task.pk)["relation"] == kind


def test_relation_is_null_off_department_boards(org):
    task = make_task(department_id=org.it.id, reporter_id=EMP_IT)
    board = _board(as_user(EMP_IT), _path("personal"))
    assert _card(board, task.pk)["relation"] is None


def test_itops_task_is_not_on_it_board(org):
    task = make_task(department_id=org.itops.id)
    board = _board(as_elevated(), _path("department", org.it.id))
    assert task.pk not in _ids(board)


def test_foreign_department_board_is_404(org):
    response = _get(as_user(EMP_IT), _path("department", org.ops.id))
    assert (response.status_code, _code(response)) == (404, "board_not_found")


def test_unknown_department_board_is_404(org):
    response = _get(as_elevated(), _path("department", 987654))
    assert (response.status_code, _code(response)) == (404, "board_not_found")


def test_director_opens_any_department_board(org):
    task = make_task(department_id=org.ops.id)
    board = _board(as_user(OD), _path("department", org.ops.id))
    assert task.pk in _ids(board)


def test_department_board_header(org):
    board = _board(as_user(EMP_IT), _path("department", org.it.id))
    assert board["board"] == {"kind": "department", "id": org.it.id, "title": org.it.name,
                              "background": {"type": "gradient", "value": "neutral"}}


# ── список досок ─────────────────────────────────────────────────────────

def test_boards_list_director_gets_inactive_department_last(org):
    listing = _board(as_user(OD), f"{BASE}/boards/")
    rows = listing["departments"]
    old = next(row for row in rows if row["id"] == org.old.id)
    assert (old["is_active"], old["source"], rows.index(old)) == (
        False, "all", max(i for i, row in enumerate(rows) if not row["is_active"]))
    assert all(row["is_active"] for row in rows[:rows.index(old)]), rows


@pytest.mark.parametrize("user", [EMP_IT, HEAD_IT])
def test_boards_list_hides_inactive_department(org, user):
    listing = _board(as_user(user), f"{BASE}/boards/")
    assert org.old.id not in {row["id"] for row in listing["departments"]}


def test_boards_list_sources_for_head(org):
    listing = _board(as_user(HEAD_IT), f"{BASE}/boards/")
    got = [(row["id"], row["source"], row["depth"]) for row in listing["departments"]]
    assert got == [(org.hq.id, "own", 0), (org.it.id, "managed", 0),
                   (org.dev.id, "managed", 1)]


def test_boards_list_department_row_shape(org):
    listing = _board(as_user(EMP_IT), f"{BASE}/boards/")
    assert listing["departments"][0] == {"id": org.it.id, "name": org.it.name,
                                         "path": org.it.path, "depth": 0,
                                         "source": "own", "is_active": True}


def test_boards_list_projects(org):
    board = make_board("П-B1", department=org.it)
    listing = _board(as_user(EMP_IT), f"{BASE}/boards/")
    assert (listing["personal"], listing["projects"]) == (True, [{
        "id": board.pk, "name": board.name, "color": board.color,
        "project_ref": board.project_ref, "project_code": "П-B1"}])


# ── доска проекта ────────────────────────────────────────────────────────

def test_project_board_director_sees_all_tasks(org):
    board = make_board("П-B2", department=org.it)
    task = make_task(project=board, department_id=None, reporter_id=OUTSIDER)
    assert task.pk in _ids(_board(as_user(OD), _path("project", board.pk)))


def test_project_board_employee_sees_only_visible_tasks(org):
    board = make_board("П-B3", department=org.it)
    visible = make_task(project=board, department_id=org.it.id)
    hidden = make_task(project=board, department_id=org.ops.id)
    assert _ids(_board(as_user(EMP_IT), _path("project", board.pk))) == {visible.pk}, hidden.pk


def test_project_board_holder_sees_all_tasks(org):
    board = make_board("П-B4", members=(PM,), department=org.ops)
    tasks = {make_task(project=board, department_id=org.ops.id).pk,
             make_task(project=board, reporter_id=OUTSIDER).pk}
    assert _ids(_board(as_user(PM), _path("project", board.pk))) == tasks


def test_invisible_project_board_is_404(org):
    board = make_board("П-B5", department=org.ops)
    response = _get(as_user(EMP_DEV), _path("project", board.pk))
    assert (response.status_code, _code(response)) == (404, "board_not_found")


def test_project_board_header(org):
    board = make_board("П-B6", department=org.it)
    got = _board(as_user(EMP_IT), _path("project", board.pk))["board"]
    assert got == {"kind": "project", "id": board.pk, "title": board.name,
                   "background": {"type": "color", "value": board.color}}


# ── колонки и ранги ──────────────────────────────────────────────────────

def test_board_has_all_seven_columns(org):
    board = _board(as_user(EMP_IT), _path("department", org.it.id))
    assert [(c["status"], c["count"], c["cards"], c["has_more"])
            for c in board["columns"]] == [(s, 0, [], False) for s in COLUMNS]


@pytest.mark.parametrize("kind", ["personal", "department", "project"])
def test_rank_is_never_exposed(org, kind):
    project = make_board("П-B7", department=org.it)
    task = make_task(department_id=org.it.id, project=project, reporter_id=EMP_IT)
    board_id = {"personal": EMP_IT, "department": org.it.id, "project": project.pk}[kind]
    BoardCardRank.objects.create(board_kind=kind, board_id=board_id, task=task, rank="V")
    payload = _board(as_user(EMP_IT), _path(kind, board_id))
    assert "rank" not in _keys(payload)
    assert task.pk in _ids(payload)


def test_column_order_ranked_then_newest_then_id(org):
    base = timezone.now()
    tasks = make_tasks(6, department_id=org.it.id, status=Status.TODO)
    a, b, c, d, e, f = tasks
    stamps = {a: base - dt.timedelta(days=5), b: base - dt.timedelta(days=4),
              c: base - dt.timedelta(days=3), d: base - dt.timedelta(days=1),
              e: base - dt.timedelta(days=2), f: base - dt.timedelta(days=2)}
    for task, stamp in stamps.items():
        Task.objects.filter(pk=task.pk).update(created_at=stamp)
    for task, rank in ((c, "V"), (a, "k")):
        BoardCardRank.objects.create(board_kind=BoardKind.DEPARTMENT, board_id=org.it.id,
                                     task=task, rank=rank)
    board = _board(as_user(EMP_IT), _path("department", org.it.id))
    got = [card["id"] for card in _column(board, "todo")["cards"]]
    assert got == [c.pk, a.pk, d.pk, f.pk, e.pk, b.pk]


def test_column_is_cut_at_200_cards(org):
    make_tasks(201, department_id=org.it.id, status=Status.TODO)
    column = _column(_board(as_user(EMP_IT), _path("department", org.it.id)), "todo")
    assert (len(column["cards"]), column["count"], column["has_more"]) == (200, 201, True)


# ── карточка ─────────────────────────────────────────────────────────────

def test_card_shape(org):
    project = make_board("П-B8", department=org.it)
    label = make_label("Срочно", color="#e11d48")
    task = make_task(department_id=org.it.id, project=project, assignee_id=EMP_IT,
                     priority="high", description="Описание", progress_percent=30,
                     due_date=dt.date(2026, 10, 25), status=Status.TODO)
    task.labels.add(label)
    add_assignee(task, EMP_IT)
    add_assignee(task, EMP_DEV, AssigneeRole.COLLABORATOR)
    add_delegate(task, OUTSIDER)
    add_watcher(task, HEAD_IT)
    add_comment(task, EMP_IT)
    add_comment(task, EMP_IT)
    add_attachment(task, EMP_IT)
    card = _card(_board(as_user(EMP_IT), _path("department", org.it.id)), task.pk)
    assert card == {
        "id": task.pk, "key": task.key, "summary": task.summary, "status": "todo",
        "priority": "high",
        "labels": [{"id": label.pk, "name": "Срочно", "color": "#e11d48"}],
        "due_date": "2026-10-25", "completed_at": None, "progress_percent": 30,
        "has_description": True,
        "counts": {"comments": 2, "attachments": 1},
        "members": [{"user_id": EMP_IT, "name": None, "avatar_url": None, "role": "primary"},
                    {"user_id": EMP_DEV, "name": None, "avatar_url": None,
                     "role": "collaborator"}],
        "project": {"id": project.pk, "name": project.name, "color": project.color},
        "department": {"id": org.it.id, "name": org.it.name},
        "relation": "own", "my_role": None, "is_new": False,
        "can": {"status": True, "reorder": True},
    }


def test_card_without_description(org):
    task = make_task(department_id=org.it.id)
    card = _card(_board(as_user(EMP_IT), _path("department", org.it.id)), task.pk)
    assert card["has_description"] is False


# ── фильтры ──────────────────────────────────────────────────────────────

def _todo(org, **fields):
    return make_task(department_id=org.it.id, status=Status.TODO, **fields)


def test_filter_due_soon_bounds(org, monkeypatch):
    _today(monkeypatch)
    inside = {_todo(org, due_date=TODAY).pk, _todo(org, due_date=TODAY + dt.timedelta(days=2)).pk}
    _todo(org, due_date=TODAY + dt.timedelta(days=3))
    _todo(org, due_date=TODAY - dt.timedelta(days=1))
    _todo(org)
    board = _board(as_user(EMP_IT), _path("department", org.it.id), due="soon")
    assert _ids(board) == inside


def test_filter_due_overdue_skips_done(org, monkeypatch):
    _today(monkeypatch)
    late = _todo(org, due_date=TODAY - dt.timedelta(days=1))
    make_task(department_id=org.it.id, status=Status.DONE, completed_at=timezone.now(),
              due_date=TODAY - dt.timedelta(days=1))
    _todo(org, due_date=TODAY)
    board = _board(as_user(EMP_IT), _path("department", org.it.id), due="overdue")
    assert _ids(board) == {late.pk}


def test_filter_due_none(org):
    bare = _todo(org)
    _todo(org, due_date=TODAY)
    board = _board(as_user(EMP_IT), _path("department", org.it.id), due="none")
    assert _ids(board) == {bare.pk}


def _done(org, completed_at):
    return make_task(department_id=org.it.id, status=Status.DONE, completed_at=completed_at)


def test_done_window_default_30_days(org, monkeypatch):
    _now(monkeypatch)
    inside = _done(org, NOW - dt.timedelta(days=30) + dt.timedelta(hours=1))
    _done(org, NOW - dt.timedelta(days=31))
    _done(org, None)
    board = _board(as_user(EMP_IT), _path("department", org.it.id))
    assert _ids(board) == {inside.pk}


def test_done_days_zero_shows_all(org, monkeypatch):
    _now(monkeypatch)
    tasks = {_done(org, NOW - dt.timedelta(days=1)).pk,
             _done(org, NOW - dt.timedelta(days=400)).pk, _done(org, None).pk}
    board = _board(as_user(EMP_IT), _path("department", org.it.id), done_days=0)
    assert _ids(board) == tasks


def test_done_days_custom_window(org, monkeypatch):
    _now(monkeypatch)
    inside = _done(org, NOW - dt.timedelta(days=2))
    _done(org, NOW - dt.timedelta(days=4))
    board = _board(as_user(EMP_IT), _path("department", org.it.id), done_days=3)
    assert _ids(board) == {inside.pk}


def test_filter_unknown_member_is_empty(org):
    _todo(org, assignee_id=EMP_IT)
    board = _board(as_user(EMP_IT), _path("department", org.it.id), member=987654)
    assert _ids(board) == set()


def test_filter_member_matches_assignee_row(org):
    task = _todo(org)
    add_assignee(task, EMP_DEV, AssigneeRole.COLLABORATOR)
    _todo(org, assignee_id=EMP_IT)
    board = _board(as_user(EMP_IT), _path("department", org.it.id), member=EMP_DEV)
    assert _ids(board) == {task.pk}


def test_filter_unknown_label_is_empty(org):
    task = _todo(org)
    task.labels.add(make_label())
    board = _board(as_user(EMP_IT), _path("department", org.it.id), label=987654)
    assert _ids(board) == set()


def test_filter_label(org):
    label = make_label()
    task = _todo(org)
    task.labels.add(label)
    _todo(org)
    board = _board(as_user(EMP_IT), _path("department", org.it.id), label=label.pk)
    assert _ids(board) == {task.pk}


def test_filter_q_matches_summary_and_key(org):
    by_summary = _todo(org, summary="Закупка кабеля")
    by_key = _todo(org)
    _todo(org, summary="Другое")
    board = _board(as_user(EMP_IT), _path("department", org.it.id), q="кабел")
    by_key_board = _board(as_user(EMP_IT), _path("department", org.it.id), q=by_key.key)
    assert (_ids(board), by_key.pk in _ids(by_key_board)) == ({by_summary.pk}, True)


def test_role_filter_on_personal_board(org):
    watched = make_task()
    add_watcher(watched, EMP_IT)
    assigned = make_task(assignee_id=EMP_IT)
    add_watcher(assigned, EMP_IT)
    board = _board(as_user(EMP_IT), _path("personal"), role="watcher")
    assert _ids(board) == {watched.pk}, assigned.pk


@pytest.mark.parametrize("params", [
    {"done_days": "abc"}, {"done_days": "-1"}, {"done_days": "3651"},
    {"due": "later"}, {"label": "x"}, {"member": "1.5"},
])
def test_bad_filter_is_422(org, params):
    response = _get(as_user(EMP_IT), _path("department", org.it.id), **params)
    assert response.status_code == 422, response.content


@pytest.mark.parametrize("params", [{"role": "owner"}, {"new": "maybe"}])
def test_bad_personal_filter_is_422(org, params):
    response = _get(as_user(EMP_IT), _path("personal"), **params)
    assert response.status_code == 422, response.content


# ── флаги ``can`` против исхода ``PATCH status`` ─────────────────────────

#: (пользователь, доска) → (can.status, can.reorder). Задача — отдела dev,
#: исполнитель EMP_DEV, наблюдатель OUTSIDER, доска проекта P (отдел it,
#: владелец PM, PM — участник «Проекта»).
FLAG_TABLE = [
    (EMP_DEV, "personal", (True, True)),
    (EMP_DEV, "dev", (True, True)),
    (OUTSIDER, "personal", (False, True)),
    (EMP_IT, "it", (False, False)),
    (EMP_IT, "project", (False, False)),
    (HEAD_IT, "it", (True, True)),
    (HEAD_IT, "dev", (True, True)),
    (HEAD_IT, "project", (True, True)),
    (OD, "it", (False, False)),
    (OD, "project", (False, False)),
    (PM, "project", (False, True)),
    (ELEVATED, "it", (True, True)),
    (ELEVATED, "project", (True, True)),
]


@pytest.mark.parametrize(("user", "where", "expected"), FLAG_TABLE)
def test_can_flags_match_patch_status(org, user, where, expected):
    project = make_board("П-F1", members=(PM,), department=org.it, owner_id=PM)
    task = make_task(department_id=org.dev.id, assignee_id=EMP_DEV, project=project,
                     status=Status.TODO)
    add_assignee(task, EMP_DEV)
    add_watcher(task, OUTSIDER)
    path = {"personal": _path("personal"), "dev": _path("department", org.dev.id),
            "it": _path("department", org.it.id),
            "project": _path("project", project.pk)}[where]
    headers = as_elevated() if user == ELEVATED else as_user(user)
    can = _card(_board(headers, path), task.pk)["can"]
    patched = patch_json(Client(), f"{BASE}/tasks/{task.pk}/", {"status": "in_progress"},
                         **headers)
    assert ((can["status"], can["reorder"]), patched.status_code == 200) == (
        expected, expected[0])


@pytest.mark.parametrize(("user", "where", "expected"), [
    (EMP_IT, "personal", ["backlog", "todo"]),
    (EMP_IT, "it", ["backlog", "todo"]),
    (OD, "it", []),
    (EMP_IT, "project_it", ["backlog", "todo"]),
    (PM, "project_ops", ["backlog", "todo"]),
    (OD, "project_ops", []),
    (ELEVATED, "it", ["backlog", "todo", "in_progress", "in_review", "blocked"]),
])
def test_create_statuses(org, user, where, expected):
    project_it = make_board("П-C1", department=org.it)
    project_ops = make_board("П-C2", members=(PM,), department=org.ops, owner_id=PM)
    path = {"personal": _path("personal"), "it": _path("department", org.it.id),
            "project_it": _path("project", project_it.pk),
            "project_ops": _path("project", project_ops.pk)}[where]
    headers = as_elevated() if user == ELEVATED else as_user(user)
    assert _board(headers, path)["can"] == {"create_statuses": expected}


# ── ``hr`` выключен ──────────────────────────────────────────────────────

def test_hr_off_department_board_is_503_before_404(org, monkeypatch):
    _hr_off(monkeypatch)
    response = _get(as_user(EMP_IT), _path("department", org.ops.id))
    assert (response.status_code, _code(response)) == (503, "service_disabled")


def test_hr_off_department_board_is_503_before_bad_filter(org, monkeypatch):
    _hr_off(monkeypatch)
    response = _get(as_user(EMP_IT), _path("department", org.it.id), done_days=-1)
    assert (response.status_code, _code(response)) == (503, "service_disabled")


def test_invisible_board_is_404_before_bad_filter(org):
    response = _get(as_user(EMP_IT), _path("department", org.ops.id), due="someday")
    assert (response.status_code, _code(response)) == (404, "board_not_found")


def test_hr_off_boards_list_has_no_departments(org, monkeypatch):
    _hr_off(monkeypatch)
    listing = _board(as_user(OD), f"{BASE}/boards/")
    assert listing["departments"] == []


def test_hr_off_personal_board_works(org, monkeypatch):
    task = make_task(reporter_id=EMP_IT, department_id=org.it.id)
    _hr_off(monkeypatch)
    assert task.pk in _ids(_board(as_user(EMP_IT), _path("personal")))


# ── число запросов ───────────────────────────────────────────────────────

def _rich(n: int, org, project) -> None:
    """``n`` карточек со всеми связями: число запросов не должно от них зависеть."""
    label = make_label()
    tasks = make_tasks(n, department_id=org.it.id, project=project, assignee_id=EMP_IT,
                       status=Status.TODO, description="текст")
    TaskAssignee.objects.bulk_create(
        [TaskAssignee(task=t, user_id=EMP_IT, role=AssigneeRole.PRIMARY) for t in tasks])
    TaskDelegate.objects.bulk_create([TaskDelegate(task=t, user_id=EMP_DEV) for t in tasks])
    TaskWatcher.objects.bulk_create([TaskWatcher(task=t, user_id=HEAD_IT) for t in tasks])
    TaskComment.objects.bulk_create([TaskComment(task=t, body="к") for t in tasks])
    TaskAttachment.objects.bulk_create(
        [TaskAttachment(task=t, file_path="k", filename="f") for t in tasks])
    Task.labels.through.objects.bulk_create(
        [Task.labels.through(task_id=t.pk, label_id=label.pk) for t in tasks])
    TaskDepartmentLink.objects.bulk_create(
        [TaskDepartmentLink(task=t, department_id=org.dev.id) for t in tasks])


#: Таблицы платформы за кэшем на 5 с (рубильник сервисов, резолв компании
#: запроса): истечёт кэш между замерами — лишние запросы, к доске не
#: относящиеся. Их не считаем.
_TTL_CACHED = ("core_service_status", '"companies_')


def _counted(context) -> int:
    return sum(1 for q in context.captured_queries
               if not any(table in q["sql"] for table in _TTL_CACHED))


@pytest.mark.parametrize("kind", ["personal", "department", "project"])
def test_board_query_count_flat(org, kind):
    project = make_board("П-Q1", department=org.it)
    path = _path(kind, {"personal": None, "department": org.it.id, "project": project.pk}[kind])
    headers = as_user(EMP_IT)
    client = Client()
    _rich(5, org, project)
    assert client.get(path, **headers).status_code == 200            # разогрев
    with CaptureQueriesContext(connection) as small:
        assert client.get(path, **headers).status_code == 200
    _rich(145, org, project)
    with CaptureQueriesContext(connection) as large:
        response = client.get(path, **headers)
    assert len(_column(response.json(), "todo")["cards"]) == 150
    assert _counted(large) == _counted(small), (_counted(small), _counted(large))
    assert _counted(small) <= BOARD_QUERY_CAP, _counted(small)
