"""Дочерние ручки доски проекта — та же видимость, что ``projects/<id>``
(ревью связности 22.11, H-04, H-05; план §7 п. 1.10).

H-04: держатели ``project.board`` (ТД, ОД, ГД — все связанные доски, ПМ —
доски проектов-участия) получали 200 на ``projects/<id>`` и 404 на план-факт,
численность и карточку пакета работ: ручки звали ``get_project``/
``get_roadmap`` без досок держателя. Видимость агрегата шире — но строки
задач внутри по-прежнему режет видимость задач: задача пакета, которой
держатель не видит, не попадает ни в отчёты, ни в план-факт пакета.

H-05: владелец доски (``Project.owner_id``) ставил в неё задачи (201), а сама
доска отвечала ему 404 и в списке не значилась. Право ставить задачи
(``task_service.can_create_on_project``) теперь всегда внутри видимости.
Зона записи прежняя: держатель узла и владелец вне отдела доску и пакет не
правят, численность ведут только владелец и администратор.
"""

from __future__ import annotations

import datetime as dt

import pytest
from django.test import Client

from apps.tasks.models import (DailyReport, Roadmap, Site, SiteBlock, WorkRole,
                               WorkVolumeType)

from .helpers import BASE, admin_token, auth, patch_json, post_json
from .org_fixtures import (EMP_IT, GD, OD, OUTSIDER, PM, TD, as_user, make_board,
                           make_org, make_task)

pytestmark = pytest.mark.django_db

DAY = dt.date(2026, 11, 2)
HOLDERS = [TD, OD, GD, PM]


@pytest.fixture
def org():
    return make_org()


@pytest.fixture
def pack(org):
    """Доска «Проекта» с ПМ-участником, вне отделов держателей; пакет работ с
    задачей доски (видна держателям, K-14) и личной задачей постороннего без
    проекта и отдела (не видна никому из них)."""
    board = make_board("П-H04", members=(PM,), department=org.ops)
    block = SiteBlock.objects.create(site=Site.objects.create(name="Объект H04", code="H04"),
                                     name="Блок 1")
    roadmap = Roadmap.objects.create(project=board, site_block=block, name="Каркас H04",
                                     planned_start_date=DAY, planned_end_date=DAY)
    on_board = make_task(project=board, roadmap=roadmap, reporter_id=OUTSIDER,
                         assignee_id=OUTSIDER, start_date=DAY, due_date=DAY)
    private = make_task(roadmap=roadmap, reporter_id=OUTSIDER, assignee_id=OUTSIDER,
                        start_date=DAY, due_date=DAY, summary="Личное OUTSIDER H04")
    valy = WorkVolumeType.objects.create(slug="valy-h04", name="Валы H04")
    for task in (on_board, private):
        DailyReport.objects.create(task=task, volume_type=valy, author_id=OUTSIDER,
                                   work_date=DAY, quantity=5, comment=f"отчёт {task.key}")
    return board, block, roadmap, on_board, private


def _read_urls(board, roadmap) -> list[str]:
    return [
        f"{BASE}/projects/{board.pk}/",
        f"{BASE}/plan-fact/project/{board.pk}/?date=2026-11-30",
        f"{BASE}/projects/{board.pk}/staff-board/?date=2026-11-02",
        f"{BASE}/projects/{board.pk}/staff-reports/",
        f"{BASE}/roadmaps/{roadmap.pk}/",
        f"{BASE}/roadmaps/{roadmap.pk}/metrics/",
        f"{BASE}/roadmaps/{roadmap.pk}/daily-reports/",
        f"{BASE}/plan-fact/roadmap/{roadmap.pk}/?date=2026-11-30",
    ]


# ── H-04: держатели «Доски задач проекта» ────────────────────────────────

@pytest.mark.parametrize("viewer", HOLDERS)
def test_holder_opens_every_child_handle_of_the_board(pack, viewer):
    board, _, roadmap, _, _ = pack
    client = Client()
    for url in _read_urls(board, roadmap):
        response = client.get(url, **as_user(viewer))
        assert response.status_code == 200, (url, response.content)


@pytest.mark.parametrize("viewer", HOLDERS)
def test_holder_does_not_get_rows_of_invisible_tasks(pack, viewer):
    _, _, roadmap, on_board, private = pack
    client = Client()
    reports = client.get(f"{BASE}/roadmaps/{roadmap.pk}/daily-reports/",
                         **as_user(viewer)).json()
    assert {row["task_id"] for row in reports} == {on_board.pk}
    plan_fact = client.get(f"{BASE}/plan-fact/roadmap/{roadmap.pk}/?date=2026-11-30",
                           **as_user(viewer)).json()
    assert {child["id"] for child in plan_fact["children"]} == {on_board.pk}
    assert "Личное OUTSIDER H04" not in str(plan_fact)
    tasks = client.get(f"{BASE}/roadmaps/{roadmap.pk}/tasks/", **as_user(viewer)).json()
    assert {row["id"] for row in tasks} == {on_board.pk}


def test_admin_still_sees_every_row(pack):
    _, _, roadmap, on_board, private = pack
    reports = Client().get(f"{BASE}/roadmaps/{roadmap.pk}/daily-reports/",
                           **auth(admin_token())).json()
    assert {row["task_id"] for row in reports} == {on_board.pk, private.pk}


def test_employee_outside_the_board_still_gets_404(pack):
    board, _, roadmap, _, _ = pack
    client = Client()
    for url in _read_urls(board, roadmap):
        assert client.get(url, **as_user(EMP_IT)).status_code == 404, url


def test_pm_does_not_see_a_board_he_is_not_member_of(org):
    board = make_board("П-H04-чужой", department=org.ops)
    block = SiteBlock.objects.create(site=Site.objects.create(name="Объект H04b", code="H4B"),
                                     name="Блок 1")
    roadmap = Roadmap.objects.create(project=board, site_block=block, name="Чужой пакет")
    client = Client()
    for url in _read_urls(board, roadmap):
        assert client.get(url, **as_user(PM)).status_code == 404, url
    # ТД с «все проекты» — видит.
    assert client.get(f"{BASE}/roadmaps/{roadmap.pk}/", **as_user(TD)).status_code == 200


@pytest.mark.parametrize("viewer", HOLDERS)
def test_holder_still_cannot_write(pack, viewer):
    board, block, roadmap, _, _ = pack
    role = WorkRole.objects.create(slug="montazh-h04", name="Монтажник H04")
    client = Client()
    staff = post_json(client, f"{BASE}/projects/{board.pk}/staff-reports/", {
        "site_block_id": block.pk, "work_date": "2026-11-02",
        "lines": [{"work_role_id": role.pk, "headcount": 3}]}, **as_user(viewer))
    assert staff.status_code == 403, staff.content
    edit = patch_json(client, f"{BASE}/roadmaps/{roadmap.pk}/", {"name": "x"},
                      **as_user(viewer))
    assert edit.status_code in (403, 404), edit.content
    board_edit = patch_json(client, f"{BASE}/projects/{board.pk}/", {"description": "x"},
                            **as_user(viewer))
    assert board_edit.status_code in (403, 404), board_edit.content


# ── H-05: владелец доски ─────────────────────────────────────────────────

@pytest.fixture
def owned(org):
    """Доска вне отдела EMP_IT, у которой он владелец; узла ``project.board``
    у него нет."""
    board = make_board("П-H05", department=org.ops, owner_id=EMP_IT)
    block = SiteBlock.objects.create(site=Site.objects.create(name="Объект H05", code="H05"),
                                     name="Блок 1")
    roadmap = Roadmap.objects.create(project=board, site_block=block, name="Пакет H05")
    hidden = make_task(project=board, roadmap=roadmap, reporter_id=OUTSIDER,
                       assignee_id=OUTSIDER)
    return board, roadmap, hidden


def test_owner_sees_his_board_in_list_and_card(owned):
    board, roadmap, _ = owned
    client = Client()
    listed = client.get(f"{BASE}/projects/", **as_user(EMP_IT))
    assert listed.status_code == 200
    assert board.pk in {row["id"] for row in listed.json()}
    assert client.get(f"{BASE}/projects/{board.pk}/", **as_user(EMP_IT)).status_code == 200
    roadmaps = client.get(f"{BASE}/roadmaps/?project_id={board.pk}", **as_user(EMP_IT))
    assert {row["id"] for row in roadmaps.json()} == {roadmap.pk}
    for url in (f"{BASE}/roadmaps/{roadmap.pk}/",
                f"{BASE}/plan-fact/project/{board.pk}/?date=2026-11-30",
                f"{BASE}/projects/{board.pk}/staff-board/?date=2026-11-02"):
        assert client.get(url, **as_user(EMP_IT)).status_code == 200, url
    # ``boards/`` и ``boards/projects/<id>`` (``board_service``) намеренно не
    # тронуты: их заменяет реализация досок Руслана (S1–S6) — владельца туда
    # добавить при слиянии через ``project_service.visibility_for(scope)``.


def test_owner_still_does_not_see_tasks_he_has_no_part_in(owned):
    """Видна доска — не значит видна каждая её задача: правило задач прежнее
    (мастер-план §5.2 — доска проекта ``Visible(u) & project``)."""
    board, roadmap, hidden = owned
    client = Client()
    tasks = client.get(f"{BASE}/projects/{board.pk}/tasks/", **as_user(EMP_IT)).json()
    assert hidden.pk not in {row["id"] for row in tasks}
    assert client.get(f"{BASE}/tasks/{hidden.pk}/", **as_user(EMP_IT)).status_code == 404


def test_task_creation_right_implies_board_visibility(owned):
    board, roadmap, _ = owned
    client = Client()
    created = post_json(client, f"{BASE}/tasks/", {"summary": "От владельца",
                                                   "roadmap_id": roadmap.pk},
                        **as_user(EMP_IT))
    assert created.status_code == 201, created.content
    assert client.get(f"{BASE}/projects/{board.pk}/", **as_user(EMP_IT)).status_code == 200


def test_holder_without_create_right_keeps_deliberate_403(pack):
    """Держатель узла доску видит, но задачи в неё не ставит (S2-21)."""
    _, _, roadmap, _, _ = pack
    created = post_json(Client(), f"{BASE}/tasks/", {"summary": "От ТД",
                                                     "roadmap_id": roadmap.pk},
                        **as_user(TD))
    assert created.status_code == 403
    assert created.json()["code"] == "task_project_forbidden"
