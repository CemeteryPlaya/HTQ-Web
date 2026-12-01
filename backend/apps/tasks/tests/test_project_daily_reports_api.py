"""Выработка проекта за день или период — ``GET projects/<id>/daily-reports`` (волна 4, п.13, R4.2).

Спека ``docs/plans/2026-12-01-review-fixes-wave4-spec.md`` §2.2, AC-1…AC-14.
Круг смотрящих — как у численности (``_staff_project``): администратор,
владелец проекта, держатель «Доски задач проекта». Строки — все отчёты задач
проекта; ``task_visible`` и ``comment`` — по видимости задачи вызывающему.

Проект — доска отдела ``ops``, владелец — ``EMP_IT`` (стандартный
``helpers.token()``, отдел ``it``). T1 — его задача (он исполнитель), T2 и
T3 — задачи ``ops``, где он не участник. Держатель доски — ``PM`` (участник
«Проекта» с узлом ``project.board``).
"""

from __future__ import annotations

import datetime as dt

import pytest
from django.db import connection
from django.test import Client
from django.test.utils import CaptureQueriesContext
from django.utils import timezone

from apps.tasks.models import DailyReport, Site, SiteBlock, Task, WorkVolumeType

from .helpers import BASE, admin_token, auth, token
from .org_fixtures import (
    EMP_DEV, EMP_IT, HEAD_OPS, OUTSIDER, PM, as_user, make_board, make_org, make_task,
)

pytestmark = pytest.mark.django_db

NOBODY = 4242           # учётка без единой роли — гейт модуля


@pytest.fixture
def setup():
    org = make_org()
    project = make_board("П-PDR", members=(PM,), department=org.ops, owner_id=EMP_IT)
    site = Site.objects.create(name="Объект PDR", code="PDR")
    block = SiteBlock.objects.create(site=site, name="Блок 1", order=1)
    volume = WorkVolumeType.objects.create(slug="pdr-beton", name="Бетон")
    t1 = make_task(project=project, department_id=org.ops.id, assignee_id=EMP_IT,
                   site=site, site_block=block)
    t2 = make_task(project=project, department_id=org.ops.id, assignee_id=OUTSIDER,
                   site=site, site_block=block)
    t3 = make_task(project=project, department_id=org.ops.id, assignee_id=OUTSIDER)
    return {"org": org, "project": project, "site": site, "block": block,
            "volume": volume, "t1": t1, "t2": t2, "t3": t3}


def _report(task, volume, day, **over) -> DailyReport:
    fields = {"task": task, "volume_type": volume, "work_date": day, "quantity": 10,
              "headcount": 4, "author_id": OUTSIDER, "comment": ""}
    fields.update(over)
    return DailyReport.objects.create(**fields)


def _url(project, query: str = "") -> str:
    path = f"{BASE}/projects/{project.id}/daily-reports"
    return f"{path}?{query}" if query else path


def _get(project, headers, query: str = ""):
    return Client().get(_url(project, query), **headers)


def _rows(project, headers, query: str = "") -> list[dict]:
    resp = _get(project, headers, query)
    assert resp.status_code == 200, resp.content[:500]
    return resp.json()


def _staff_status(project, headers) -> int:
    return Client().get(f"{BASE}/projects/{project.id}/staff-board", **headers).status_code


def _owner():
    return auth(token())


def _holder():
    return as_user(PM)


def _admin():
    return auth(admin_token())


# ── AC-1…AC-4: отрезок ──────────────────────────────────────────────────

def test_owner_sees_all_project_reports_today(setup):
    today = timezone.localdate()
    v = setup["volume"]
    r1 = _report(setup["t1"], v, today)
    r2 = _report(setup["t2"], v, today)
    r3 = _report(setup["t3"], v, today)
    _report(setup["t1"], v, today - dt.timedelta(days=1))
    ids = {row["id"] for row in _rows(setup["project"], _owner())}
    assert ids == {r1.id, r2.id, r3.id}


def test_period_bounds_and_order(setup):
    v, t1, t2 = setup["volume"], setup["t1"], setup["t2"]
    _report(t1, v, dt.date(2026, 11, 24))
    a = _report(t1, v, dt.date(2026, 11, 25))
    b = _report(t2, v, dt.date(2026, 11, 30))
    c = _report(t1, v, dt.date(2026, 11, 30))
    d = _report(t2, v, dt.date(2026, 11, 27))
    _report(t2, v, dt.date(2026, 12, 1))
    rows = _rows(setup["project"], _owner(), "date_from=2026-11-25&date_to=2026-11-30")
    assert [r["id"] for r in rows] == [c.id, b.id, d.id, a.id]


def test_single_bound_is_one_day(setup):
    v, t1 = setup["volume"], setup["t1"]
    only = _report(t1, v, dt.date(2026, 11, 25))
    _report(t1, v, dt.date(2026, 11, 26))
    _report(t1, v, dt.date(2026, 11, 24))
    assert [r["id"] for r in _rows(setup["project"], _owner(), "date_from=2026-11-25")] == [only.id]
    assert [r["id"] for r in _rows(setup["project"], _owner(), "date_to=2026-11-25")] == [only.id]


def test_period_validation(setup):
    project, owner = setup["project"], _owner()
    assert _get(project, owner, "date_from=2026-12-02&date_to=2026-12-01").status_code == 422
    too_long = _get(project, owner, "date_from=2026-09-01&date_to=2026-12-03")     # 94 дня
    assert too_long.status_code == 422
    assert too_long.json() == {"detail": "Период — не больше 93 дней"}
    assert _get(project, owner, "date_from=2026-09-01&date_to=2026-12-02").status_code == 200
    assert _get(project, owner, "date_from=2026-12-01&date_to=2026-12-01").status_code == 200
    bad = _get(project, owner, "date_from=abc")
    roadmap = Client().get(f"{BASE}/roadmaps/999999/daily-reports?date_from=abc", **owner)
    assert bad.status_code == roadmap.status_code == 422
    assert bad.json() == roadmap.json()


# ── AC-5…AC-8: права и видимость ────────────────────────────────────────

def test_access_matrix(setup):
    project = setup["project"]
    _report(setup["t1"], setup["volume"], timezone.localdate())
    for headers, expected in (
        (_admin(), 200),
        (_holder(), 200),
        (_owner(), 200),
        (as_user(HEAD_OPS), 403),          # видит проект своим отделом, не владелец
        (as_user(EMP_DEV), 404),           # проект вне видимости
    ):
        assert _staff_status(project, headers) == expected      # круг — как у численности
        assert _get(project, headers).status_code == expected


def test_other_project_excluded(setup):
    other = make_board("П-PDR2", department=setup["org"].ops, owner_id=EMP_IT)
    foreign = make_task(project=other, assignee_id=EMP_IT)
    today = timezone.localdate()
    _report(foreign, setup["volume"], today)
    mine = _report(setup["t1"], setup["volume"], today)
    assert [r["id"] for r in _rows(setup["project"], _admin())] == [mine.id]


def test_deleted_report_and_task_excluded(setup):
    today = timezone.localdate()
    v = setup["volume"]
    kept = _report(setup["t1"], v, today)
    _report(setup["t1"], v, today, is_deleted=True)
    _report(setup["t2"], v, today)
    Task.objects.filter(pk=setup["t2"].pk).update(is_deleted=True)
    for headers in (_owner(), _admin()):
        assert [r["id"] for r in _rows(setup["project"], headers)] == [kept.id]


def test_task_visible_flags(setup):
    today = timezone.localdate()
    v = setup["volume"]
    for task in (setup["t1"], setup["t2"], setup["t3"]):
        _report(task, v, today)
    owner = {r["task_id"]: r["task_visible"] for r in _rows(setup["project"], _owner())}
    assert owner == {setup["t1"].id: True, setup["t2"].id: False, setup["t3"].id: False}
    for headers in (_holder(), _admin()):
        assert _staff_status(setup["project"], headers) == 200
        flags = {r["task_id"]: r["task_visible"] for r in _rows(setup["project"], headers)}
        assert flags == {setup["t1"].id: True, setup["t2"].id: True, setup["t3"].id: True}


def test_row_fields(setup):
    today = timezone.localdate()
    _report(setup["t1"], setup["volume"], today, quantity=12.5, headcount=3, comment="к1")
    bare = _report(setup["t3"], setup["volume"], today)
    rows = {r["id"]: r for r in _rows(setup["project"], _admin())}
    row = next(r for r in rows.values() if r["task_id"] == setup["t1"].id)
    assert row["task_key"] == setup["t1"].key
    assert row["task_summary"] == setup["t1"].summary
    assert row["task_visible"] is True
    assert row["volume_type_name"] == "Бетон"
    assert row["unit"] == str(setup["volume"].unit)
    assert row["quantity"] == 12.5
    assert row["headcount"] == 3
    assert "author_name" in row
    assert row["work_date"] == today.isoformat()
    assert row["site_id"] == setup["site"].id
    assert row["site_name"] == "Объект PDR"
    assert row["site_block_id"] == setup["block"].id
    assert row["site_block_name"] == "Блок 1"
    assert row["comment"] == "к1"
    assert rows[bare.id]["site_name"] is None
    assert rows[bare.id]["site_block_name"] is None
    assert rows[bare.id]["site_id"] is None
    assert rows[bare.id]["site_block_id"] is None


def test_query_count_constant(setup):
    project, v, site = setup["project"], setup["volume"], setup["site"]
    today = timezone.localdate()

    def grow(n, start):
        for i in range(n):
            block = SiteBlock.objects.create(site=site, name=f"Блок {start + i}", order=start + i)
            task = make_task(project=project, department_id=setup["org"].ops.id,
                             assignee_id=EMP_IT if i % 2 else OUTSIDER,
                             site=site, site_block=block)
            _report(task, v, today, author_id=EMP_IT if i % 2 else OUTSIDER)

    grow(3, 10)
    owner = _owner()
    _get(project, owner)                     # прогрев кэша ServiceStatus
    with CaptureQueriesContext(connection) as small:
        assert len(_rows(project, owner)) == 3
    grow(27, 100)
    _get(project, owner)
    with CaptureQueriesContext(connection) as large:
        assert len(_rows(project, owner)) == 30
    assert len(large) == len(small)


# ── AC-11, AC-12: гейт и компания ───────────────────────────────────────

def test_auth_and_gate(setup):
    project = setup["project"]
    _owner()
    assert Client().get(_url(project), HTTP_X_HTQ_COMPANY=_owner()["HTTP_X_HTQ_COMPANY"]).status_code == 401
    nobody = auth(token(user_id=NOBODY, sub=str(NOBODY)))
    assert _get(project, nobody).status_code == 403


def test_no_company_403_before_sql(setup):
    project = setup["project"]
    headers = {"HTTP_AUTHORIZATION": f"Bearer {token(is_superuser=True)}"}
    for query in ("", "date_from=abc"):
        with CaptureQueriesContext(connection) as ctx:
            resp = Client().get(_url(project, query), **headers)
        assert resp.status_code == 403
        assert resp.json()["code"] == "company_required"
        assert not any('"tasks_' in q["sql"] for q in ctx.captured_queries)


# ── AC-14: комментарий невидимых задач ──────────────────────────────────

def test_comment_hidden_for_invisible_tasks(setup):
    today = timezone.localdate()
    v = setup["volume"]
    _report(setup["t1"], v, today, comment="к1", quantity=1, headcount=1)
    _report(setup["t2"], v, today, comment="к2", quantity=2, headcount=2)
    _report(setup["t3"], v, today, comment="к3", quantity=3, headcount=3)
    resp = _get(setup["project"], _owner())
    assert resp.status_code == 200
    by_task = {r["task_id"]: r for r in resp.json()}
    assert by_task[setup["t1"].id]["comment"] == "к1"
    for key, qty in (("t2", 2), ("t3", 3)):
        row = by_task[setup[key].id]
        assert row["comment"] is None
        assert row["quantity"] == qty
        assert row["headcount"] == qty
        assert "author_name" in row and "author_id" in row
    assert "к2".encode() not in resp.content
    assert "к3".encode() not in resp.content
    for headers in (_holder(), _admin()):
        comments = {r["comment"] for r in _rows(setup["project"], headers)}
        assert comments == {"к1", "к2", "к3"}
