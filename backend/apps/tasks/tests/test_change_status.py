"""Смена статуса задачи — одна функция для ``PATCH`` и ``move`` (канбан K2.3).

Спека этапа 2 §K2.3, §5 «``test_change_status.py``», S2-06: ``PATCH status``
теперь пишет строку журнала ``status`` (раньше не писал — сознательное
изменение поведения); запрещённый переход — прежний 400 ``{"detail"}``;
«Готово» ставит ``completed_at`` и прогресс 100; уведомление основному
исполнителю — прежнее. ``task_service.change_status`` меняет задачу только в
памяти — сохраняет вызывающий.
"""

from __future__ import annotations

import pytest
from django.test import Client

from apps.notifications.models import Notification
from apps.tasks.models import Status, Task, TaskActivity
from apps.tasks.services import task_service

from .helpers import BASE, patch_json
from .org_fixtures import EMP_DEV, EMP_IT, as_user, make_org, make_task

pytestmark = pytest.mark.django_db


@pytest.fixture
def org():
    return make_org()


def _patch(task_id, body, user_id=EMP_IT):
    return patch_json(Client(), f"{BASE}/tasks/{task_id}/", body, **as_user(user_id))


def _journal(task) -> list[tuple[str, str | None, str | None, int | None]]:
    return list(TaskActivity.objects.filter(task=task, field_name="status")
                .values_list("field_name", "old_value", "new_value", "actor_id"))


def test_patch_status_writes_status_journal(org):
    task = make_task(department_id=org.it.id, reporter_id=EMP_IT, status=Status.TODO)
    response = _patch(task.pk, {"status": "in_progress"})
    assert response.status_code == 200, response.content
    assert _journal(task) == [("status", "todo", "in_progress", EMP_IT)]


def test_patch_forbidden_transition_is_old_400(org):
    task = make_task(department_id=org.it.id, reporter_id=EMP_IT, status=Status.BACKLOG)
    response = _patch(task.pk, {"status": "done"})
    assert response.status_code == 400
    body = response.json()
    assert set(body) == {"detail"} and "Cannot transition" in body["detail"]
    task.refresh_from_db()
    assert task.status == Status.BACKLOG
    assert _journal(task) == []


def test_patch_same_status_is_still_400(org):
    """Того же статуса в FSM нет — ``PATCH`` отвечает прежним 400."""
    task = make_task(department_id=org.it.id, reporter_id=EMP_IT, status=Status.TODO)
    response = _patch(task.pk, {"status": "todo"})
    assert response.status_code == 400
    assert _journal(task) == []


def test_patch_done_stamps_completion_and_progress(org):
    task = make_task(department_id=org.it.id, reporter_id=EMP_IT,
                     status=Status.IN_PROGRESS, progress_percent=10)
    response = _patch(task.pk, {"status": "done"})
    assert response.status_code == 200, response.content
    task.refresh_from_db()
    assert task.completed_at is not None and task.progress_percent == 100


def test_patch_status_notifies_primary_assignee(org):
    task = make_task(department_id=org.it.id, reporter_id=EMP_IT, assignee_id=EMP_DEV,
                     status=Status.TODO)
    _patch(task.pk, {"status": "in_progress"})
    rows = list(Notification.objects.filter(target_type="task", target_id=str(task.pk))
                .values_list("recipient_id", "actor_id", "title"))
    assert rows == [(EMP_DEV, EMP_IT,
                     f"Статус задачи {task.key} изменён: К выполнению → В работе")]


def test_patch_with_other_fields_journals_status_once(org):
    task = make_task(department_id=org.it.id, reporter_id=EMP_IT, status=Status.TODO,
                     summary="до")
    _patch(task.pk, {"status": "in_progress", "summary": "после"})
    fields = sorted(TaskActivity.objects.filter(task=task)
                    .values_list("field_name", flat=True))
    assert fields == ["status", "summary"]


# ── сама функция ─────────────────────────────────────────────────────────

def test_change_status_mutates_in_memory_only(org):
    task = make_task(department_id=org.it.id, status=Status.IN_PROGRESS)
    task_service.change_status(task, Status.DONE, EMP_IT)
    assert task.status == Status.DONE
    assert task.completed_at is not None and task.progress_percent == 100
    stored = Task.objects.get(pk=task.pk)
    assert stored.status == Status.IN_PROGRESS and stored.completed_at is None
    assert _journal(task) == [("status", "in_progress", "done", EMP_IT)]


def test_change_status_rejects_fsm_edge_without_side_effects(org):
    task = make_task(department_id=org.it.id, assignee_id=EMP_DEV, status=Status.BACKLOG)
    with pytest.raises(ValueError):
        task_service.change_status(task, Status.DONE, EMP_IT)
    assert task.status == Status.BACKLOG
    assert _journal(task) == []
    assert not Notification.objects.filter(target_id=str(task.pk)).exists()


def test_change_status_rejects_same_status(org):
    task = make_task(department_id=org.it.id, status=Status.TODO)
    with pytest.raises(ValueError):
        task_service.change_status(task, Status.TODO, EMP_IT)


def test_change_status_without_assignee_sends_nothing(org):
    task = make_task(department_id=org.it.id, status=Status.TODO)
    task_service.change_status(task, Status.IN_PROGRESS, EMP_IT)
    assert not Notification.objects.filter(target_id=str(task.pk)).exists()
