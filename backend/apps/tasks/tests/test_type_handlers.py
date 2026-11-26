"""Типы задач с хозяином — точка расширения ``services/type_handlers.py``.

Рекрутинг (22.11): кадры ведут заявку на подбор задачей «Подбор сотрудника»,
подзадачи «Собеседование» и «Выход сотрудника» ставят сами. Здесь — контракт
точки расширения на пробном хозяине, без кадров: колбэки в транзакции правки,
откат при ошибке хозяина, создаваемые и системные типы, замок типа, крючок
смены статуса на каждом пути, внутренние перенос и «Взять в работу», блок
карточки и поля справочника типов.
"""

from __future__ import annotations

import datetime as dt
from types import SimpleNamespace

import pytest
from django.core.exceptions import ImproperlyConfigured
from django.test import Client

from apps.core.services import ServiceDisabled
from apps.tasks import interface as tasks_interface
from apps.tasks.models import Status, Task, TaskActivity, TaskDepartmentLink, TaskType
from apps.tasks.services import type_handlers
from htqweb.errors import DomainError

from .helpers import BASE, admin_token, auth, patch_json, post_json
from .org_fixtures import EMP_IT, HEAD_IT, as_user, make_org, make_task

pytestmark = pytest.mark.django_db

SLUG = "probe-owned"
MANAGED = "probe-managed"


@pytest.fixture
def org():
    return make_org()


@pytest.fixture
def probe(org):
    TaskType.objects.get_or_create(slug=SLUG, defaults={"name": "Проба", "is_system": True})
    TaskType.objects.get_or_create(slug=MANAGED, defaults={"name": "Проба системы",
                                                           "is_system": True})
    calls: list[tuple] = []
    state = {"fail": None, "department_id": org.ops.id}

    def prepare(extension, actor_id):
        calls.append(("prepare", extension, actor_id))
        if state["fail"] == "prepare":
            raise DomainError("probe_bad", "Плохой блок", status=422)
        return {"department_id": state["department_id"], "due_date": dt.date(2030, 1, 1),
                "data": {"echo": extension}}

    def created(task_id, data, actor_id):
        calls.append(("created", task_id, data, actor_id))
        if state["fail"] == "created":
            raise DomainError("probe_failed", "Хозяин упал", status=409)

    def status_changed(task_id, old, new, actor_id):
        calls.append(("status", task_id, old, new, actor_id))

    def deleted(task_id, actor_id):
        calls.append(("deleted", task_id, actor_id))

    def card(task_id, token):
        if state["fail"] == "card":
            raise ServiceDisabled("hr", "выключен")
        return {"task_id": task_id, "viewer": getattr(token, "user_id", None)}

    tasks_interface.register_type_handler(
        SLUG, owner="probe", label="Проба", creatable=True, hint=lambda: "Подсказка пробы",
        prepare=prepare, created=created, status_changed=status_changed, deleted=deleted,
        card=card, forbidden_message="Пробу ставит глава отдела")
    tasks_interface.register_type_handler(
        MANAGED, owner="probe", label="Проба системы", status_changed=status_changed,
        card=card)
    yield SimpleNamespace(calls=calls, state=state)
    type_handlers._HANDLERS.pop(SLUG, None)
    type_handlers._HANDLERS.pop(MANAGED, None)


def _create(user_id, **body):
    return post_json(Client(), f"{BASE}/tasks/", {"summary": "Заявка", **body},
                     **as_user(user_id))


def _typed_task(slug=SLUG, **fields) -> Task:
    return make_task(task_type=TaskType.objects.get(slug=slug), **fields)


def _code(response):
    return response.json().get("code")


# ── создание ────────────────────────────────────────────────────────────────

def test_owner_routes_the_department_and_creates_its_object(probe, org):
    response = _create(HEAD_IT, task_type=SLUG, extension={"position": 5})
    assert response.status_code == 201, response.content
    body = response.json()
    assert body["department_id"] == org.ops.id
    assert body["due_date"] == "2030-01-01"
    assert set(TaskDepartmentLink.objects.filter(task_id=body["id"])
               .values_list("department_id", "kind")) == {(org.ops.id, "member"),
                                                          (org.it.id, "origin")}
    assert probe.calls == [("prepare", {"position": 5}, HEAD_IT),
                           ("created", body["id"], {"echo": {"position": 5}}, HEAD_IT)]


@pytest.mark.parametrize("stage, status", [("prepare", 422), ("created", 409)])
def test_owner_failure_rolls_the_task_back(probe, stage, status):
    probe.state["fail"] = stage
    response = _create(HEAD_IT, task_type=SLUG, summary="Откатится", extension={})
    assert response.status_code == status, response.content
    assert not Task.objects.filter(summary="Откатится").exists()


def test_member_gets_the_owner_explanation_instead_of_own_department(probe):
    response = _create(EMP_IT, task_type=SLUG, extension={})
    assert response.status_code == 403
    assert _code(response) == "task_department_forbidden"
    assert response.json()["detail"] == "Пробу ставит глава отдела"


def test_extension_block_rules(probe):
    assert _code(_create(HEAD_IT, task_type=SLUG)) == "task_extension_required"
    assert _code(_create(HEAD_IT, extension={"x": 1})) == "task_extension_unexpected"
    managed = _create(HEAD_IT, task_type=MANAGED)
    assert managed.status_code == 422 and _code(managed) == "task_type_managed"


def test_owner_creates_its_managed_subtask_inside(probe, org):
    parent = _typed_task(department_id=org.ops.id, priority="high")
    task_id = tasks_interface.create_linked_task(
        type_slug=MANAGED, summary="Собеседование", parent_id=parent.pk,
        assignee_id=HEAD_IT, reporter_id=EMP_IT, due_date=dt.date(2030, 2, 1),
        checklist=("Шаги", ["Первый", "Второй"]))
    task = Task.objects.get(pk=task_id)
    assert (task.task_type.slug, task.parent_id, task.department_id, task.priority,
            task.assignee_id, task.reporter_id) == (MANAGED, parent.pk, org.ops.id, "high",
                                                     HEAD_IT, EMP_IT)
    assert [item.text for item in task.checklists.get().items.order_by("position")] == [
        "Первый", "Второй"]


def test_owned_type_never_changes(probe):
    owned = _typed_task()
    plain = make_task()
    client = Client()
    for task, slug in ((owned, "task"), (plain, SLUG)):
        response = patch_json(client, f"{BASE}/tasks/{task.pk}/", {"task_type": slug},
                              **auth(admin_token()))
        assert response.status_code == 422, response.content
        assert _code(response) == "task_type_locked"


# ── смена статуса и удаление ────────────────────────────────────────────────

def test_owner_hears_every_status_path(probe, org):
    client = Client()
    patched = _typed_task(department_id=org.it.id, status=Status.TODO)
    assert patch_json(client, f"{BASE}/tasks/{patched.pk}/", {"status": "in_progress"},
                      **auth(admin_token())).status_code == 200
    claimed = _typed_task(department_id=org.it.id, status=Status.TODO)
    assert client.post(f"{BASE}/tasks/{claimed.pk}/claim", **as_user(EMP_IT)).status_code == 200
    moved = _typed_task(department_id=org.it.id, status=Status.IN_PROGRESS)
    assert post_json(client, f"{BASE}/tasks/{moved.pk}/transfer",
                     {"department_id": org.ops.id}, **as_user(HEAD_IT)).status_code == 200
    deleted = _typed_task(department_id=org.it.id)
    assert client.delete(f"{BASE}/tasks/{deleted.pk}/", **auth(admin_token())).status_code == 204

    assert probe.calls == [
        ("status", patched.pk, "todo", "in_progress", 9),
        ("status", claimed.pk, "todo", "in_progress", EMP_IT),
        ("status", moved.pk, "in_progress", "todo", HEAD_IT),
        ("deleted", deleted.pk, 9),
    ]


def test_internal_move_walks_the_schema_as_one_change(probe, org):
    task = _typed_task(department_id=org.it.id, status=Status.TODO)
    assert tasks_interface.move_task(task.pk, "done", actor_id=None) is True
    task.refresh_from_db()
    assert task.status == Status.DONE and task.completed_at is not None
    assert list(TaskActivity.objects.filter(task=task, field_name="status")
                .values_list("old_value", "new_value")) == [("todo", "done")]
    assert probe.calls == [("status", task.pk, "todo", "done", None)]
    assert tasks_interface.move_task(task.pk, "done") is False


def test_internal_claim_ignores_the_department_rule(probe, org):
    task = _typed_task(department_id=org.ops.id, status=Status.TODO)
    tasks_interface.claim_task(task.pk, EMP_IT)
    task.refresh_from_db()
    assert (task.assignee_id, task.status) == (EMP_IT, Status.IN_PROGRESS)
    with pytest.raises(DomainError):
        tasks_interface.claim_task(task.pk, HEAD_IT)


def test_update_linked_task_changes_only_its_fields(probe, org):
    task = _typed_task(department_id=org.it.id)
    tasks_interface.update_linked_task(task.pk, actor_id=EMP_IT, due_date=dt.date(2030, 3, 3),
                                       assignee_id=HEAD_IT)
    task.refresh_from_db()
    assert (task.due_date, task.assignee_id) == (dt.date(2030, 3, 3), HEAD_IT)
    with pytest.raises(ValueError):
        tasks_interface.update_linked_task(task.pk, status="done")


def test_delete_linked_task_is_a_soft_delete_heard_by_the_owner(probe, org):
    task = _typed_task(department_id=org.it.id, status=Status.DONE)
    assert tasks_interface.delete_linked_task(task.pk, actor_id=EMP_IT) is True
    task.refresh_from_db()
    assert task.is_deleted is True                       # строка и журнал остаются
    assert probe.calls == [("deleted", task.pk, EMP_IT)]
    assert tasks_interface.delete_linked_task(task.pk, actor_id=EMP_IT) is False
    assert tasks_interface.delete_linked_task(987654) is False


# ── карточка и справочник ──────────────────────────────────────────────────

def test_card_block_comes_from_the_owner(probe):
    task = _typed_task()
    url = f"{BASE}/tasks/{task.pk}/"
    body = Client().get(url, **auth(admin_token())).json()
    assert body["extension"] == {"type": SLUG, "task_id": task.pk, "viewer": 9}
    probe.state["fail"] = "card"
    assert Client().get(url, **auth(admin_token())).json()["extension"] is None
    assert Client().get(f"{BASE}/tasks/{make_task().pk}/",
                        **auth(admin_token())).json()["extension"] is None


def test_task_types_tell_which_are_owned(probe):
    rows = {row["slug"]: row for row in
            Client().get(f"{BASE}/task-types/", **auth()).json()}
    assert (rows[SLUG]["managed"], rows[SLUG]["creatable"], rows[SLUG]["hint"]) == (
        True, True, "Подсказка пробы")
    assert (rows[MANAGED]["managed"], rows[MANAGED]["creatable"]) == (True, False)
    assert (rows["task"]["managed"], rows["task"]["creatable"]) == (False, True)


def test_transition_path_follows_the_schema():
    assert type_handlers.transition_path("todo", "done") == ["in_progress", "done"]
    assert type_handlers.transition_path("cancelled", "in_progress") == ["todo", "in_progress"]
    assert type_handlers.transition_path("blocked", "blocked") == []


def test_second_owner_of_a_type_is_refused(probe):
    with pytest.raises(ImproperlyConfigured):
        tasks_interface.register_type_handler(SLUG, owner="someone-else", label="Чужая")
