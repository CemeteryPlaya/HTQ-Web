"""Уведомления задач — человеческим текстом и не самому себе (ревью
связности 22.11, H-15, M-24; план §7 п. 1.15).

H-15: в колокольчик (центр уведомлений, ``title``) уходил машинный код вида
``status_changed:TASK-47`` — фронт показывал его как есть. Теперь заголовок —
готовая русская фраза; машинные поля, по которым фронт выбирает значок, звук
и ссылку, прежние: ``event="tasks.task"``, ``target_type="task"``,
``target_id`` — id задачи.

M-24: автор действия получал уведомление о собственной смене статуса
(``recipient_id == actor_id``) — себя не уведомляем.
"""

from __future__ import annotations

import pytest
from django.test import Client

from apps.notifications.models import Notification
from apps.tasks.models import Status
from apps.tasks.services import task_service

from .helpers import BASE, patch_json, post_json
from .org_fixtures import EMP_DEV, EMP_IT, as_user, make_org, make_task

pytestmark = pytest.mark.django_db


@pytest.fixture
def org():
    return make_org()


def _notes(task) -> list[tuple]:
    return list(Notification.objects.filter(target_type="task", target_id=str(task.pk))
                .order_by("created_at").values_list("recipient_id", "event", "title"))


def test_status_change_text_names_task_and_both_statuses(org):
    task = make_task(department_id=org.it.id, reporter_id=EMP_IT, assignee_id=EMP_DEV,
                     status=Status.TODO)
    response = patch_json(Client(), f"{BASE}/tasks/{task.pk}/", {"status": "in_progress"},
                          **as_user(EMP_IT))
    assert response.status_code == 200, response.content
    assert _notes(task) == [
        (EMP_DEV, "tasks.task", f"Статус задачи {task.key} изменён: К выполнению → В работе")]


def test_own_status_change_does_not_notify_the_actor(org):
    task = make_task(department_id=org.it.id, reporter_id=EMP_IT, assignee_id=EMP_IT,
                     status=Status.TODO)
    response = patch_json(Client(), f"{BASE}/tasks/{task.pk}/", {"status": "in_progress"},
                          **as_user(EMP_IT))
    assert response.status_code == 200, response.content
    assert _notes(task) == []


def test_assignment_text_and_no_self_notice(org):
    response = post_json(Client(), f"{BASE}/tasks/", {
        "summary": "Смонтировать каркас", "department_id": org.it.id,
        "assignees": [{"user_id": EMP_IT, "role": "primary"},
                      {"user_id": EMP_DEV, "role": "collaborator"}]}, **as_user(EMP_IT))
    assert response.status_code == 201, response.content
    key = response.json()["key"]
    rows = list(Notification.objects.filter(target_type="task",
                                            target_id=str(response.json()["id"]))
                .values_list("recipient_id", "title"))
    assert rows == [(EMP_DEV, f"Вам назначена задача {key}: Смонтировать каркас")]


def test_supervisor_and_delegate_texts(org):
    task = make_task(department_id=org.it.id, reporter_id=EMP_IT, summary="Кровля")
    task_service.set_supervisor(task.pk, EMP_DEV, EMP_IT)
    task_service.add_delegate(task.pk, 4242, EMP_IT)
    titles = {recipient: title for recipient, _event, title in _notes(task)}
    assert titles == {
        EMP_DEV: f"Вы назначены руководителем задачи {task.key}: Кровля",
        4242: f"Вам делегирована задача {task.key}: Кровля",
    }


def test_self_supervisor_does_not_notify(org):
    task = make_task(department_id=org.it.id, reporter_id=EMP_IT)
    task_service.set_supervisor(task.pk, EMP_IT, EMP_IT)
    assert _notes(task) == []


def test_system_actor_still_notifies(org):
    """Без актора (фон, перенос данных) уведомление уходит, как раньше."""
    task = make_task(department_id=org.it.id, assignee_id=EMP_IT, status=Status.TODO)
    task_service.change_status(task, Status.IN_PROGRESS, None)
    assert [row[0] for row in _notes(task)] == [EMP_IT]
