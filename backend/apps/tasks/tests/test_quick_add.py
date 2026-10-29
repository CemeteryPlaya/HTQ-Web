"""Быстрое добавление карточки на доску — ``POST tasks/`` с ``board`` (канбан,
этап 2, K2.4).

Спека этапа 2 §1, §K2.4, §5 «``test_quick_add.py``»; решения S2-02, S2-09,
S2-10, S2-21. Порядок проверок: доска отдела при выключенном ``hr`` — 503 →
доска видна (404 ``board_not_found``) → отдел/проект доски подставляются ДО
правил отдела → противоречие доске — 422 ``task_board_mismatch`` → статус из
``can.create_statuses`` доски → создание → карточка в КОНЕЦ своей колонки
(вся неранжированная часть окна получает ранги) → задача не на доске — 422 и
откат. Ответ — прежний ``build_detail``.

Таблица «пользователь × доска»: ``can.create_statuses`` из ответа доски
совпадает с набором статусов, с которыми ``POST`` отвечает 201 (S2-09).
"""

from __future__ import annotations

import pytest
from django.test import Client

from apps.tasks.models import (BoardCardRank, BoardKind, DepartmentLinkKind, ProjectSite,
                               Roadmap, Site, SiteBlock, Status, Task, TaskDepartmentLink)

from .helpers import BASE, post_json
from .org_fixtures import (ELEVATED, EMP_DEV, EMP_IT, HEAD_IT, OD, OUTSIDER, PM, TD,
                           as_elevated, as_user, make_board, make_org, make_task)

pytestmark = pytest.mark.django_db

DEPT = BoardKind.DEPARTMENT
PROJECT = BoardKind.PROJECT
PERSONAL = BoardKind.PERSONAL

ALL_STATUSES = ["backlog", "todo", "in_progress", "in_review", "blocked", "done",
                "cancelled"]
BASIC = ["backlog", "todo"]
ELEVATED_SET = ["backlog", "todo", "in_progress", "in_review", "blocked"]


@pytest.fixture
def org():
    return make_org()


# ── помощники ────────────────────────────────────────────────────────────

def _ref(kind: str, board_id=None) -> dict:
    return {"kind": kind} if board_id is None else {"kind": kind, "id": board_id}


def _path(kind: str, board_id=None) -> str:
    if kind == PERSONAL:
        return f"{BASE}/boards/personal"
    if kind == DEPT:
        return f"{BASE}/boards/departments/{board_id}"
    return f"{BASE}/boards/projects/{board_id}"


def _headers(user_id: int) -> dict:
    return as_elevated() if user_id == ELEVATED else as_user(user_id)


def _create(headers, board: dict | None = None, **body):
    payload = {"summary": "Быстрая карточка", **body}
    if board is not None:
        payload["board"] = board
    return post_json(Client(), f"{BASE}/tasks/", payload, **headers)


def _code(response) -> str | None:
    return response.json().get("code")


def _board(headers, kind: str, board_id=None) -> dict:
    response = Client().get(_path(kind, board_id), **headers)
    assert response.status_code == 200, response.content
    return response.json()


def _column_ids(headers, kind: str, board_id, status: str) -> list[int]:
    column = next(c for c in _board(headers, kind, board_id)["columns"]
                  if c["status"] == status)
    return [card["id"] for card in column["cards"]]


def _keys(value) -> set[str]:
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


def _ranked(kind: str, board_id: int) -> set[int]:
    return set(BoardCardRank.objects.filter(board_kind=kind, board_id=board_id)
               .values_list("task_id", flat=True))


# ── таблица «пользователь × доска» ───────────────────────────────────────

#: (пользователь, доска, ожидаемые ``create_statuses``). Доски: ``it``/``dev``/
#: ``ops`` — отделов; ``project_it`` — доска проекта отдела it без владельца;
#: ``project_ops`` — доска отдела ops, владелец PM, PM — участник «Проекта».
CREATE_TABLE = [
    (EMP_IT, "personal", BASIC),
    (EMP_IT, "it", BASIC),
    (EMP_DEV, "dev", BASIC),
    (HEAD_IT, "dev", BASIC),            # глава — поддерево управляемого отдела
    (OD, "it", []),                     # «все отделы» — только чтение
    (OD, "project_ops", []),            # узел project.board — только чтение
    (TD, "project_ops", []),
    (EMP_IT, "project_it", BASIC),      # член отдела доски
    (PM, "project_ops", BASIC),         # владелец доски
    (OUTSIDER, "project_ops", BASIC),   # член отдела доски
    (ELEVATED, "personal", ELEVATED_SET),
    (ELEVATED, "it", ELEVATED_SET),
    (ELEVATED, "project_ops", ELEVATED_SET),
]


@pytest.mark.parametrize(("user", "where", "expected"), CREATE_TABLE)
def test_create_statuses_match_what_post_accepts(org, user, where, expected):
    project_it = make_board("П-Q1", department=org.it)
    project_ops = make_board("П-Q2", members=(PM,), department=org.ops, owner_id=PM)
    kind, board_id = {
        "personal": (PERSONAL, None), "it": (DEPT, org.it.id), "dev": (DEPT, org.dev.id),
        "ops": (DEPT, org.ops.id), "project_it": (PROJECT, project_it.pk),
        "project_ops": (PROJECT, project_ops.pk)}[where]
    headers = _headers(user)
    statuses = _board(headers, kind, board_id)["can"]["create_statuses"]

    accepted = []
    for status in ALL_STATUSES:
        response = _create(headers, _ref(kind, board_id), status=status)
        assert response.status_code in (201, 403, 422), response.content
        if response.status_code == 201:
            accepted.append(status)
    assert (statuses, accepted) == (expected, expected)


# ── доска отдела ─────────────────────────────────────────────────────────

def test_department_board_sets_department_and_puts_card_last(org):
    """Отдел доски подставляется, карточка — в конце колонки: после
    ранжированных и после всех прежде неранжированных (S2-02)."""
    older = [make_task(department_id=org.it.id, status=Status.TODO) for _ in range(3)]
    make_task(department_id=org.dev.id, status=Status.TODO)          # поддерево
    BoardCardRank.objects.create(board_kind=DEPT, board_id=org.it.id, task=older[1],
                                 rank="U")
    headers = as_user(EMP_IT)
    before = _column_ids(headers, DEPT, org.it.id, "todo")

    response = _create(headers, _ref(DEPT, org.it.id))
    assert response.status_code == 201, response.content
    task_id = response.json()["id"]
    assert Task.objects.get(pk=task_id).department_id == org.it.id
    assert _column_ids(headers, DEPT, org.it.id, "todo") == before + [task_id]
    # Вся неранжированная часть колонки получила ранги — новая карточка ниже всех.
    assert _ranked(DEPT, org.it.id) == set(before) | {task_id}


def test_second_quick_add_goes_below_the_first(org):
    headers = as_user(EMP_IT)
    first = _create(headers, _ref(DEPT, org.it.id)).json()["id"]
    second = _create(headers, _ref(DEPT, org.it.id)).json()["id"]
    assert _column_ids(headers, DEPT, org.it.id, "todo")[-2:] == [first, second]


def test_department_inside_subtree_is_kept(org):
    response = _create(as_user(EMP_IT), _ref(DEPT, org.it.id), department_id=org.dev.id)
    assert response.status_code == 201, response.content
    assert Task.objects.get(pk=response.json()["id"]).department_id == org.dev.id


@pytest.mark.parametrize("field", ["department_id", "department_ids"])
@pytest.mark.parametrize("where", ["ops", "itops", "hq"])
def test_department_outside_board_subtree_is_mismatch(org, field, where):
    department = getattr(org, where)
    value = department.id if field == "department_id" else [department.id]
    count = Task.objects.count()
    response = _create(as_user(EMP_IT), _ref(DEPT, org.it.id), **{field: value})
    assert (response.status_code, _code(response)) == (422, "task_board_mismatch")
    assert Task.objects.count() == count


def test_head_cannot_quick_add_to_foreign_department_board(org):
    """Глава ставит задачу в чужой отдел обычным созданием (связь ``origin``),
    но доски чужого отдела не видит — быстрое добавление на неё 404."""
    response = _create(as_user(HEAD_IT), _ref(DEPT, org.ops.id))
    assert (response.status_code, _code(response)) == (404, "board_not_found")
    assert _create(as_user(HEAD_IT), department_id=org.ops.id).status_code == 201


def test_head_quick_add_to_managed_subtree_board(org):
    response = _create(as_user(HEAD_IT), _ref(DEPT, org.dev.id))
    assert response.status_code == 201, response.content
    task_id = response.json()["id"]
    assert set(TaskDepartmentLink.objects.filter(task_id=task_id)
               .values_list("department_id", "kind")) == {
        (org.dev.id, DepartmentLinkKind.MEMBER)}
    assert _column_ids(as_user(HEAD_IT), DEPT, org.dev.id, "todo")[-1] == task_id


def test_director_with_all_departments_cannot_add_to_foreign_department(org):
    count = Task.objects.count()
    response = _create(as_user(OD), _ref(DEPT, org.it.id))
    assert (response.status_code, _code(response)) == (403, "task_department_forbidden")
    assert Task.objects.count() == count


# ── доска проекта ────────────────────────────────────────────────────────

def test_project_board_sets_project(org):
    project = make_board("П-Q3", department=org.it)
    response = _create(as_user(EMP_IT), _ref(PROJECT, project.pk), status="backlog")
    assert response.status_code == 201, response.content
    task_id = response.json()["id"]
    assert Task.objects.get(pk=task_id).project_id == project.pk
    assert _column_ids(as_user(EMP_IT), PROJECT, project.pk, "backlog")[-1] == task_id


def test_other_project_on_project_board_is_mismatch(org):
    project = make_board("П-Q4", department=org.it)
    other = make_board("П-Q5", department=org.it)
    response = _create(as_user(EMP_IT), _ref(PROJECT, project.pk), project_id=other.pk)
    assert (response.status_code, _code(response)) == (422, "task_board_mismatch")


def test_project_board_by_node_is_forbidden(org):
    project = make_board("П-Q6", members=(PM,), department=org.ops)
    response = _create(as_user(OD), _ref(PROJECT, project.pk))
    assert (response.status_code, _code(response)) == (403, "task_project_forbidden")


def _roadmap(project) -> Roadmap:
    site = Site.objects.create(name=f"Площадка {project.pk}", code=f"Q{project.pk}")
    ProjectSite.objects.create(project=project, site=site, is_primary=True)
    block = SiteBlock.objects.create(site=site, name="Блок 1")
    return Roadmap.objects.create(project=project, site_block=block, name="Монтаж")


def test_roadmap_of_other_allowed_project_is_rolled_back(org):
    """Пакет работ задаёт проект сам (S2-21): пакет другого проекта, куда
    вызывающему ставить можно, уводит задачу с доски — 422 и откат."""
    project = make_board("П-Q8", department=org.it)
    other = make_board("П-Q9", department=org.it)
    roadmap = _roadmap(other)
    count = Task.objects.count()
    response = _create(as_user(EMP_IT), _ref(PROJECT, project.pk), roadmap_id=roadmap.pk)
    assert (response.status_code, _code(response)) == (422, "task_board_mismatch")
    assert Task.objects.count() == count
    assert not BoardCardRank.objects.exists()


def test_roadmap_of_foreign_project_is_forbidden(org):
    """Пакет работ чужого проекта — право проверяется по итоговому проекту
    (403), а не по проекту доски."""
    project = make_board("П-Q10", department=org.it)
    foreign = make_board("П-Q11", department=org.ops)
    roadmap = _roadmap(foreign)
    count = Task.objects.count()
    response = _create(as_user(EMP_IT), _ref(PROJECT, project.pk), roadmap_id=roadmap.pk)
    assert (response.status_code, _code(response)) == (403, "task_project_forbidden")
    assert Task.objects.count() == count


def test_extra_department_follows_plain_create_rules(org):
    """Доска проверяет только основной отдел (S2-10); дополнительный отдел вне
    её поддерева решают прежние правила отдела — так же, как без доски."""
    body = {"department_ids": [org.dev.id, org.ops.id]}
    plain = _create(as_user(EMP_IT), **body)
    count = Task.objects.count()
    quick = _create(as_user(EMP_IT), _ref(DEPT, org.it.id), **body)
    assert (quick.status_code, _code(quick)) == (plain.status_code, _code(plain))
    if quick.status_code == 201:
        assert quick.json()["id"] in _column_ids(as_user(EMP_IT), DEPT, org.it.id, "todo")
    else:
        assert Task.objects.count() == count


# ── личная доска ─────────────────────────────────────────────────────────

def test_personal_board_card_goes_last(org):
    make_task(reporter_id=EMP_IT, status=Status.TODO)
    make_task(assignee_id=EMP_IT, status=Status.TODO)
    headers = as_user(EMP_IT)
    before = _column_ids(headers, PERSONAL, None, "todo")
    response = _create(headers, _ref(PERSONAL))
    assert response.status_code == 201, response.content
    assert _column_ids(headers, PERSONAL, None, "todo") == before + [response.json()["id"]]


def test_task_off_the_board_is_rolled_back(org):
    """Администратор ставит автором другого — задача на его личную доску не
    попадает: 422 и откат создания (S2-10)."""
    count = Task.objects.count()
    response = _create(as_elevated(), _ref(PERSONAL), reporter_id=EMP_IT)
    assert (response.status_code, _code(response)) == (422, "task_board_mismatch")
    assert Task.objects.count() == count
    assert not BoardCardRank.objects.exists()


# ── видимость доски и статус ─────────────────────────────────────────────

@pytest.mark.parametrize("where", ["ops_department", "unknown_department", "project_ops",
                                   "unknown_project"])
def test_invisible_board_is_404(org, where):
    project_ops = make_board("П-Q7", department=org.ops)
    board = {"ops_department": _ref(DEPT, org.ops.id),
             "unknown_department": _ref(DEPT, 999_999),
             "project_ops": _ref(PROJECT, project_ops.pk),
             "unknown_project": _ref(PROJECT, 999_999)}[where]
    count = Task.objects.count()
    response = _create(as_user(EMP_IT), board)
    assert (response.status_code, _code(response)) == (404, "board_not_found")
    assert Task.objects.count() == count


def test_invisible_board_is_404_before_mismatch_and_status(org):
    response = _create(as_user(EMP_IT), _ref(DEPT, org.ops.id), department_id=org.it.id,
                       status="in_progress")
    assert (response.status_code, _code(response)) == (404, "board_not_found")


def test_member_in_progress_is_rejected_elevated_accepted(org):
    member = _create(as_user(EMP_IT), _ref(DEPT, org.it.id), status="in_progress")
    assert (member.status_code, _code(member)) == (422, "task_status_initial")
    elevated = _create(as_elevated(), _ref(DEPT, org.it.id), status="in_progress")
    assert elevated.status_code == 201, elevated.content
    assert (_column_ids(as_elevated(), DEPT, org.it.id, "in_progress")[-1]
            == elevated.json()["id"])


@pytest.mark.parametrize("status", ["done", "cancelled"])
def test_terminal_status_with_board_is_rejected_even_for_elevated(org, status):
    response = _create(as_elevated(), _ref(DEPT, org.it.id), status=status)
    assert (response.status_code, _code(response)) == (422, "task_status_initial")
    # Без доски администратор по-прежнему создаёт задачу в любом статусе.
    assert _create(as_elevated(), status=status).status_code == 201


def test_mismatch_is_checked_before_status(org):
    response = _create(as_user(EMP_IT), _ref(DEPT, org.it.id), department_id=org.ops.id,
                       status="in_progress")
    assert (response.status_code, _code(response)) == (422, "task_board_mismatch")


# ── ``hr`` выключен ──────────────────────────────────────────────────────

@pytest.mark.parametrize("body", [
    {},
    {"department_id": "ops"},            # противоречит доске
    {"status": "in_progress"},           # статус не из create_statuses
])
@pytest.mark.parametrize("where", ["it", "ops", "unknown"])
def test_hr_off_department_board_is_503_first(org, monkeypatch, body, where):
    board_id = {"it": org.it.id, "ops": org.ops.id, "unknown": 999_999}[where]
    body = {key: (org.ops.id if value == "ops" else value) for key, value in body.items()}
    _hr_off(monkeypatch)
    count = Task.objects.count()
    response = _create(as_user(EMP_IT), _ref(DEPT, board_id), **body)
    assert (response.status_code, _code(response)) == (503, "service_disabled")
    assert Task.objects.count() == count


def test_hr_off_personal_board_works(org, monkeypatch):
    _hr_off(monkeypatch)
    response = _create(as_user(EMP_IT), _ref(PERSONAL))
    assert response.status_code == 201, response.content


# ── ответ ────────────────────────────────────────────────────────────────

def test_response_is_the_task_detail(org):
    with_board = _create(as_user(EMP_IT), _ref(DEPT, org.it.id))
    without = _create(as_user(EMP_IT), department_id=org.it.id)
    assert with_board.status_code == without.status_code == 201
    assert set(with_board.json()) == set(without.json())
    assert _keys(with_board.json()) == _keys(without.json())
    assert "rank" not in _keys(with_board.json())


def test_board_body_is_validated(org):
    response = _create(as_user(EMP_IT), {"kind": "personal", "id": EMP_IT})
    assert response.status_code == 422
    response = _create(as_user(EMP_IT), {"kind": "department"})
    assert response.status_code == 422
