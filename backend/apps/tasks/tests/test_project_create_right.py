"""Право ставить задачи в доску проекта (канбан, этап 2, K2.4, S2-21).

Спека этапа 2 §1 «Совместимость…», §K2.4, §5 «``test_project_create_right.py``».
Ставить задачу в доску проекта — при создании и правкой проекта, напрямую или
через пакет работ (``roadmap_id`` задаёт проект), с ``board`` и без — может
администратор задач, владелец доски (руководитель «Проекта») или член отдела
доски. Видимость доски через узел ``project.board`` и через «все отделы» —
только чтение: 403 ``task_project_forbidden``.
"""

from __future__ import annotations

import pytest
from django.test import Client

from apps.tasks.models import Project, ProjectSite, Roadmap, Site, SiteBlock, Task

from .helpers import BASE, patch_json, post_json
from .org_fixtures import (EMP_IT, OD, OUTSIDER, PM, TD, as_elevated, as_user, make_board,
                           make_org, make_task)

pytestmark = pytest.mark.django_db


@pytest.fixture
def org():
    return make_org()


@pytest.fixture
def boards(org):
    """``own`` — доска отдела it; ``foreign`` — доска отдела ops, владелец PM,
    PM — участник «Проекта» (видит доску узлом ``project.board``)."""
    return {"own": make_board("П-R1", department=org.it),
            "foreign": make_board("П-R2", members=(PM,), department=org.ops, owner_id=PM),
            "pm_member": make_board("П-R3", members=(PM,), department=org.ops)}


def _create(headers, **body):
    return post_json(Client(), f"{BASE}/tasks/", {"summary": "Задача доски", **body},
                     **headers)


def _patch(headers, task: Task, **body):
    return patch_json(Client(), f"{BASE}/tasks/{task.pk}/", body, **headers)


def _code(response) -> str | None:
    return response.json().get("code")


_seq = {"n": 0}


def _roadmap(project: Project) -> Roadmap:
    _seq["n"] += 1
    site = Site.objects.create(name=f"Площадка R{_seq['n']}", code=f"R{_seq['n']}")
    ProjectSite.objects.create(project=project, site=site, is_primary=True)
    block = SiteBlock.objects.create(site=site, name="Блок 1")
    return Roadmap.objects.create(project=project, site_block=block, name="Монтаж")


# ── создание ──────────────────────────────────────────────────────────────

def test_member_cannot_put_task_on_foreign_department_board(org, boards):
    count = Task.objects.count()
    response = _create(as_user(EMP_IT), project_id=boards["foreign"].pk)
    assert (response.status_code, _code(response)) == (403, "task_project_forbidden")
    assert Task.objects.count() == count


def test_foreign_project_through_roadmap_is_forbidden(org, boards):
    roadmap = _roadmap(boards["foreign"])
    response = _create(as_user(EMP_IT), roadmap_id=roadmap.pk)
    assert (response.status_code, _code(response)) == (403, "task_project_forbidden")
    # Пакет работ задаёт проект и перебивает присланный свой.
    response = _create(as_user(EMP_IT), project_id=boards["own"].pk, roadmap_id=roadmap.pk)
    assert (response.status_code, _code(response)) == (403, "task_project_forbidden")


def test_own_project_through_roadmap_is_allowed(org, boards):
    roadmap = _roadmap(boards["own"])
    response = _create(as_user(EMP_IT), roadmap_id=roadmap.pk)
    assert response.status_code == 201, response.content
    assert Task.objects.get(pk=response.json()["id"]).project_id == boards["own"].pk


@pytest.mark.parametrize(("user", "where"), [
    (PM, "pm_member"),        # ПМ — участник «Проекта», не владелец доски
    (OD, "foreign"),          # «все отделы» и узел project.board
    (TD, "foreign"),          # узел project.board и project.all
])
def test_board_node_holder_cannot_put_tasks(org, boards, user, where):
    response = _create(as_user(user), project_id=boards[where].pk)
    assert (response.status_code, _code(response)) == (403, "task_project_forbidden")


@pytest.mark.parametrize(("user", "where"), [
    (PM, "foreign"),          # владелец доски
    (OUTSIDER, "foreign"),    # член отдела доски (ops)
    (EMP_IT, "own"),          # член отдела доски (it)
])
def test_owner_and_department_member_can_put_tasks(org, boards, user, where):
    response = _create(as_user(user), project_id=boards[where].pk)
    assert response.status_code == 201, response.content
    assert Task.objects.get(pk=response.json()["id"]).project_id == boards[where].pk


@pytest.mark.parametrize("where", ["own", "foreign", "pm_member"])
def test_elevated_puts_tasks_anywhere(org, boards, where):
    response = _create(as_elevated(), project_id=boards[where].pk)
    assert response.status_code == 201, response.content


def test_task_without_project_needs_no_right(org, boards):
    assert _create(as_user(OD)).status_code == 201


# ── правка ────────────────────────────────────────────────────────────────

def test_patch_project_into_foreign_board_is_forbidden(org, boards):
    task = make_task(reporter_id=EMP_IT, department_id=org.it.id)
    response = _patch(as_user(EMP_IT), task, project_id=boards["foreign"].pk)
    assert (response.status_code, _code(response)) == (403, "task_project_forbidden")
    task.refresh_from_db()
    assert task.project_id is None


def test_patch_roadmap_of_foreign_project_is_forbidden(org, boards):
    task = make_task(reporter_id=EMP_IT, department_id=org.it.id, project=boards["own"])
    roadmap = _roadmap(boards["foreign"])
    response = _patch(as_user(EMP_IT), task, roadmap_id=roadmap.pk)
    assert (response.status_code, _code(response)) == (403, "task_project_forbidden")
    task.refresh_from_db()
    assert (task.project_id, task.roadmap_id) == (boards["own"].pk, None)


def test_patch_project_into_own_board_is_allowed(org, boards):
    task = make_task(reporter_id=EMP_IT, department_id=org.it.id)
    response = _patch(as_user(EMP_IT), task, project_id=boards["own"].pk)
    assert response.status_code == 200, response.content
    task.refresh_from_db()
    assert task.project_id == boards["own"].pk


def test_patch_without_project_change_is_not_checked(org, boards):
    """Задача уже стоит в чужой доске (поставил администратор): правка прочих
    полей и повтор того же проекта право не проверяют; снять проект можно."""
    task = make_task(reporter_id=EMP_IT, department_id=org.it.id, project=boards["foreign"])
    assert _patch(as_user(EMP_IT), task, summary="Новое имя").status_code == 200
    assert _patch(as_user(EMP_IT), task,
                  project_id=boards["foreign"].pk).status_code == 200
    assert _patch(as_user(EMP_IT), task, project_id=None).status_code == 200


def test_elevated_patch_project_anywhere(org, boards):
    task = make_task(department_id=org.it.id)
    response = _patch(as_elevated(), task, project_id=boards["pm_member"].pk)
    assert response.status_code == 200, response.content
