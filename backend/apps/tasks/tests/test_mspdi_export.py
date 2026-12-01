"""Выгрузка таблицы задач в MS Project — ``GET tasks/export.mspdi.xml`` (волна 4, п.9, R4.1).

Спека ``docs/plans/2026-12-01-review-fixes-wave4-spec.md`` §2.1, AC-1…AC-33.
«Сегодня» — 01.12.2026 (автоиспользуемая фикстура подменяет
``mspdi_export.today``), производственный календарь — ``apps.core.kz_holidays``
плюс ручные строки ``refdata.ProductionDay``.
"""

from __future__ import annotations

import inspect
import json
import random
import time
import xml.etree.ElementTree as ET
from datetime import date, timedelta

import pytest
from django.contrib.auth import get_user_model
from django.db import connection
from django.test import Client
from django.test.utils import CaptureQueriesContext
from django.urls import resolve

from apps.access.tests.helpers import assign
from apps.core import kz_holidays
from apps.core.models import ServiceStatus
from apps.refdata import interface as refdata_interface
from apps.refdata.models import ProductionDay
from apps.tasks import views
from apps.tasks.models import AssigneeRole, LinkType, Task, TaskAssignee, TaskLink
from apps.tasks.services import link_service, mspdi_export

from .helpers import BASE, COMPANY, admin_token, auth, token
from .org_fixtures import (
    EMP_DEV, EMP_IT, HEAD_IT, OUTSIDER, add_assignee, as_user, make_board, make_label,
    make_org, make_task, make_tasks,
)

pytestmark = pytest.mark.django_db

URL = f"{BASE}/tasks/export.mspdi.xml"
NS = "{http://schemas.microsoft.com/project}"
TODAY = date(2026, 12, 1)


@pytest.fixture(autouse=True)
def _today(monkeypatch):
    monkeypatch.setattr(mspdi_export, "today", lambda: TODAY)


# ── помощники ───────────────────────────────────────────────────────────

def _get(query: str = "", headers: dict | None = None):
    path = f"{URL}?{query}" if query else URL
    return Client().get(path, **(headers if headers is not None else auth(admin_token())))


def _xml(resp) -> ET.Element:
    assert resp.status_code == 200, resp.content[:500]
    return ET.fromstring(resp.content)


def _tasks(root: ET.Element) -> list[ET.Element]:
    return root.find(f"{NS}Tasks").findall(f"{NS}Task")


def _by_uid(root: ET.Element) -> dict[int, ET.Element]:
    return {int(t.findtext(f"{NS}UID")): t for t in _tasks(root)}


def _uids(root: ET.Element) -> list[int]:
    return [int(t.findtext(f"{NS}UID")) for t in _tasks(root)]


def _txt(el: ET.Element, tag: str) -> str | None:
    return el.findtext(f"{NS}{tag}")


def _preds(task_el: ET.Element) -> list[int]:
    return [int(p.findtext(f"{NS}PredecessorUID")) for p in task_el.findall(f"{NS}PredecessorLink")]


def _edges(root: ET.Element) -> set[tuple[int, int]]:
    out = set()
    for t in _tasks(root):
        uid = int(_txt(t, "UID"))
        for p in _preds(t):
            out.add((p, uid))
    return out


def _acyclic(root: ET.Element) -> bool:
    """Кан по рёбрам ``PredecessorLink`` файла."""
    edges = _edges(root)
    nodes = set(_uids(root))
    indeg = {n: 0 for n in nodes}
    adj: dict[int, list[int]] = {n: [] for n in nodes}
    for a, b in edges:
        adj[a].append(b)
        indeg[b] += 1
    queue = [n for n in nodes if indeg[n] == 0]
    seen = 0
    while queue:
        n = queue.pop()
        seen += 1
        for m in adj[n]:
            indeg[m] -= 1
            if indeg[m] == 0:
                queue.append(m)
    return seen == len(nodes)


def _count(monkeypatch, name: str) -> list:
    calls: list = []
    original = getattr(refdata_interface, name)

    def wrapper(*args, **kwargs):
        calls.append((args, kwargs))
        return original(*args, **kwargs)

    monkeypatch.setattr(refdata_interface, name, wrapper)
    return calls


def _prod_day(day: date, day_type: str, note: str | None = None) -> ProductionDay:
    return ProductionDay.objects.create(date=day, day_type=day_type, note=note,
                                        working_days_since_epoch=0)


def _user(pk: int, first: str, last: str):
    return get_user_model().objects.create(pk=pk, username=f"mspdi{pk}",
                                           email=f"mspdi{pk}@htq.test",
                                           first_name=first, last_name=last)


def _list_ids(query: str, headers: dict) -> list[int]:
    resp = Client().get(f"{BASE}/tasks/?{query}", **headers)
    assert resp.status_code == 200, resp.content[:500]
    return [row["id"] for row in resp.json()]


def _file_calendar(root: ET.Element) -> tuple[set[int], dict[date, bool]]:
    cal = root.find(f"{NS}Calendars").find(f"{NS}Calendar")
    working_week = set()
    for wd in cal.find(f"{NS}WeekDays").findall(f"{NS}WeekDay"):
        if _txt(wd, "DayWorking") == "1":
            working_week.add(int(_txt(wd, "DayType")))
    exceptions: dict[date, bool] = {}
    exc_el = cal.find(f"{NS}Exceptions")
    if exc_el is not None:
        for ex in exc_el.findall(f"{NS}Exception"):
            d = date.fromisoformat(ex.find(f"{NS}TimePeriod").findtext(f"{NS}FromDate")[:10])
            exceptions[d] = _txt(ex, "DayWorking") == "1"
    return working_week, exceptions


def _file_working(day: date, week: set[int], exceptions: dict[date, bool]) -> bool:
    if day in exceptions:
        return exceptions[day]
    day_type = (day.isoweekday() % 7) + 1     # 1 — воскресенье … 7 — суббота
    return day_type in week


# ── AC-1, AC-2: ответ и права ───────────────────────────────────────────

def test_export_headers_and_raw_bytes():
    make_task(start_date=date(2026, 12, 1), due_date=date(2026, 12, 4))
    resp = _get()
    assert resp.status_code == 200
    assert resp["Content-Type"].startswith("application/xml")
    disposition = resp["Content-Disposition"]
    assert disposition.startswith("attachment")
    assert "tasks-2026-12-01.xml" in disposition
    root = _xml(resp)
    assert root.tag == f"{NS}Project"
    assert _txt(root, "SaveVersion") == "14"


def test_raw_bytes_single_default_namespace():
    a = make_task(start_date=date(2026, 12, 1), due_date=date(2026, 12, 4), assignee_id=EMP_IT)
    b = make_task(start_date=date(2026, 12, 7))
    link_service.create_link(source_id=a.id, target_id=b.id, link_type=LinkType.BLOCKS)
    raw = _get().content
    assert raw.startswith(b"<?xml")
    assert raw.count(b'<Project xmlns="http://schemas.microsoft.com/project">') == 1
    assert b"ns0:" not in raw
    assert b"xmlns:" not in raw
    assert raw.count(b"xmlns=") == 1


def test_export_requires_tasks_admin():
    make_task()
    assert _get(headers=auth()).status_code == 403            # employee-basic уровня write
    assert Client().get(URL, HTTP_X_HTQ_COMPANY=COMPANY).status_code == 401


# ── AC-3…AC-6: выборка — та же, что у списка ───────────────────────────

@pytest.fixture
def dataset():
    org = make_org()
    assign(COMPANY, HEAD_IT, "tasks", "full")
    board = make_board("П-MSPDI", department=org.it)
    label = make_label()
    statuses = ["todo", "in_progress", "done", "backlog", "cancelled"]
    tasks = []
    for i in range(30):
        task = make_task(
            status=statuses[i % len(statuses)],
            project=board if i % 3 == 0 else None,
            department_id=[org.it.id, org.dev.id, org.ops.id, org.hq.id][i % 4],
            assignee_id=[EMP_IT, EMP_DEV, HEAD_IT, OUTSIDER][i % 4] if i % 5 else None,
            reporter_id=HEAD_IT if i % 7 == 0 else None,
            summary=f"{'поиск' if i % 4 == 1 else 'работа'} {i}",
        )
        if i % 6 == 0:
            task.labels.add(label)
        tasks.append(task)
    return {"org": org, "board": board, "label": label, "tasks": tasks}


@pytest.mark.parametrize("param", [
    "status", "project_id", "standalone", "department_id", "assignee_id",
    "search", "scope_mine", "scope_department",
])
def test_filters_match_list(dataset, param):
    query = {
        "status": "status=todo",
        "project_id": f"project_id={dataset['board'].id}",
        "standalone": "standalone=true",
        "department_id": f"department_id={dataset['org'].it.id}",
        "assignee_id": f"assignee_id={EMP_DEV}",
        "search": "search=поиск",
        "scope_mine": "scope=mine",
        "scope_department": "scope=department",
    }[param]
    headers = as_user(HEAD_IT)
    listed = set(_list_ids(f"{query}&limit=200", headers))
    exported = set(_uids(_xml(_get(query, headers))))
    assert listed, "параметр отбирает хоть что-то"
    assert exported == listed
    everything = set(_list_ids("limit=200", headers))
    assert listed < everything, "параметр сужает выборку"


def test_bad_params_same_422(dataset):
    headers = as_user(HEAD_IT)
    for query in ("assignee_id=abc", "scope=x"):
        listed = Client().get(f"{BASE}/tasks/?{query}", **headers)
        exported = Client().get(f"{URL}?{query}", **headers)
        assert listed.status_code == exported.status_code == 422
        assert exported.json() == listed.json()


def test_visibility_matches_list():
    org = make_org()
    assign(COMPANY, HEAD_IT, "tasks", "full")
    own = make_task(department_id=org.it.id)
    foreign = make_task(department_id=org.ops.id)
    gone = make_task(department_id=org.it.id, is_deleted=True)
    head = as_user(HEAD_IT)
    listed = set(_list_ids("limit=200", head))
    exported = set(_uids(_xml(_get(headers=head))))
    assert own.id in listed and own.id in exported
    assert foreign.id not in listed and foreign.id not in exported
    admin = auth(admin_token())
    assert {own.id, foreign.id} <= set(_list_ids("limit=200", admin))
    assert {own.id, foreign.id} <= set(_uids(_xml(_get(headers=admin))))
    assert gone.id not in exported
    assert gone.id not in set(_uids(_xml(_get(headers=admin))))


def test_no_pagination_offset_limit_ignored():
    make_tasks(60)
    assert len(_tasks(_xml(_get()))) == 60
    for query in ("limit=10&offset=5", "limit=abc", "offset=-1"):
        assert len(_tasks(_xml(_get(query)))) == 60


def test_export_limit_counts_with_tab(monkeypatch):
    monkeypatch.setattr(mspdi_export, "EXPORT_LIMIT", 3)
    calls = []
    original = mspdi_export.render

    def spy(*args, **kwargs):
        calls.append(1)
        return original(*args, **kwargs)

    monkeypatch.setattr(mspdi_export, "render", spy)
    rows = make_tasks(4)
    resp = _get()
    assert resp.status_code == 422
    assert calls == []
    Task.objects.filter(pk=rows[0].pk).delete()
    assert _get().status_code == 200
    assert calls == [1]

    Task.objects.all().delete()
    org = make_org()
    assign(COMPANY, HEAD_IT, "tasks", "full")
    for i in range(5):
        make_task(department_id=org.it.id, reporter_id=HEAD_IT if i < 3 else None)
    head = as_user(HEAD_IT)
    mine = _get("scope=mine", head)
    assert len(_tasks(_xml(mine))) == 3
    assert _get(headers=head).status_code == 422


def test_view_uses_module_attributes():
    source = inspect.getsource(views.export_tasks_mspdi)
    for needle in ("mspdi_export.render(", "mspdi_export.collect(",
                   "mspdi_export.today(", "mspdi_export.EXPORT_LIMIT"):
        assert needle in source
    for name in ("render", "collect", "today", "EXPORT_LIMIT"):
        assert getattr(views, name, None) is not getattr(mspdi_export, name)


def test_export_limit_message(monkeypatch):
    assert mspdi_export.EXPORT_LIMIT == 5000
    monkeypatch.setattr(mspdi_export, "EXPORT_LIMIT", 3)
    make_tasks(4)
    resp = _get()
    assert resp.status_code == 422
    assert resp.json()["detail"] == "В отборе больше 3 задач — сузьте отбор"


# ── AC-7…AC-13: даты, календарь, проценты ──────────────────────────────

@pytest.mark.parametrize("fields, expected", [
    ({"start_date": date(2026, 12, 1), "due_date": date(2026, 12, 4)},
     {"Start": "2026-12-01T08:00:00", "Finish": "2026-12-04T17:00:00",
      "Duration": "PT32H0M0S", "Manual": "1", "Estimated": "0"}),
    ({"due_date": date(2026, 12, 4)},
     {"Start": "2026-12-04T08:00:00", "Finish": "2026-12-04T17:00:00",
      "Duration": "PT8H0M0S", "Manual": "1"}),
    ({"start_date": date(2026, 12, 1), "estimated_working_days": 3},
     {"Start": "2026-12-01T08:00:00", "Finish": "2026-12-03T17:00:00",
      "Duration": "PT24H0M0S"}),
    ({"start_date": date(2026, 12, 1)},
     {"Start": "2026-12-01T08:00:00", "Finish": "2026-12-01T17:00:00",
      "Duration": "PT8H0M0S"}),
    ({"estimated_working_days": 5},
     {"Start": None, "Finish": None, "Manual": "0", "Estimated": "1",
      "Duration": "PT40H0M0S"}),
    ({}, {"Start": None, "Finish": None, "Duration": "PT8H0M0S", "Estimated": "1"}),
], ids=["а", "б", "в", "г", "д", "е"])
def test_task_dates(fields, expected):
    task = make_task(**fields)
    el = _by_uid(_xml(_get()))[task.id]
    for tag, value in expected.items():
        assert _txt(el, tag) == value, tag
    if expected.get("Start"):
        assert _txt(el, "ManualStart") == expected["Start"]
        assert _txt(el, "ManualFinish") == expected["Finish"]
        assert _txt(el, "ManualDuration") == expected["Duration"]


def test_non_working_days():
    saturday = make_task(start_date=date(2026, 12, 5), due_date=date(2026, 12, 5))
    holiday = make_task(start_date=date(2026, 12, 15), due_date=date(2026, 12, 17))
    by_estimate = make_task(start_date=date(2026, 12, 15), estimated_working_days=3)
    _prod_day(date(2026, 12, 19), "working", "Рабочая суббота")
    working_saturday = make_task(start_date=date(2026, 12, 18), due_date=date(2026, 12, 21))
    tasks = _by_uid(_xml(_get()))
    assert _txt(tasks[saturday.id], "Duration") == "PT8H0M0S"
    assert _txt(tasks[holiday.id], "Duration") == "PT16H0M0S"
    assert _txt(tasks[by_estimate.id], "Finish") == "2026-12-18T17:00:00"
    assert _txt(tasks[working_saturday.id], "Duration") == "PT24H0M0S"


def test_estimate_out_of_range():
    huge = make_task(start_date=date(2026, 12, 1), estimated_working_days=4000)
    huge_no_dates = make_task(estimated_working_days=4000)
    zero = make_task(estimated_working_days=0)
    negative = make_task(start_date=date(2026, 12, 1), estimated_working_days=-3)
    tasks = _by_uid(_xml(_get()))
    assert _txt(tasks[huge.id], "Finish") == "2026-12-01T17:00:00"
    assert _txt(tasks[huge.id], "Duration") == "PT8H0M0S"
    assert _txt(tasks[huge_no_dates.id], "Duration") == "PT8H0M0S"
    assert _txt(tasks[zero.id], "Duration") == "PT8H0M0S"
    assert _txt(tasks[negative.id], "Finish") == "2026-12-01T17:00:00"
    assert _txt(tasks[negative.id], "Duration") == "PT8H0M0S"


def test_duration_matches_file_calendar():
    make_task(start_date=date(2026, 12, 1), due_date=date(2026, 12, 4))
    make_task(due_date=date(2026, 12, 4))
    make_task(start_date=date(2026, 12, 1), estimated_working_days=3)
    make_task(start_date=date(2026, 12, 5), due_date=date(2026, 12, 5))
    make_task(start_date=date(2026, 12, 15), due_date=date(2026, 12, 17))
    make_task(start_date=date(2026, 12, 15), estimated_working_days=3)
    _prod_day(date(2026, 12, 19), "working")
    make_task(start_date=date(2026, 12, 18), due_date=date(2026, 12, 21))
    make_task(start_date=date(2040, 3, 1), due_date=date(2040, 3, 9))
    root = _xml(_get())
    week, exceptions = _file_calendar(root)
    checked = 0
    for el in _tasks(root):
        if _txt(el, "Start") is None:
            continue
        start = date.fromisoformat(_txt(el, "Start")[:10])
        finish = date.fromisoformat(_txt(el, "Finish")[:10])
        days = sum(1 for n in range((finish - start).days + 1)
                   if _file_working(start + timedelta(days=n), week, exceptions))
        assert _txt(el, "Duration") == f"PT{8 * max(1, days)}H0M0S"
        checked += 1
    assert checked == 8


def test_calendar_exceptions():
    make_task(start_date=date(2026, 12, 1), due_date=date(2027, 3, 31))
    _prod_day(date(2026, 12, 19), "working")
    _prod_day(date(2027, 4, 1), "holiday", "Ручной праздник")
    tail = make_task(start_date=date(2027, 3, 29), estimated_working_days=5)
    root = _xml(_get())
    _, exceptions = _file_calendar(root)
    for holiday in (date(2026, 12, 16), date(2027, 1, 1), date(2027, 3, 8), date(2027, 4, 1)):
        assert exceptions.get(holiday) is False, holiday
    for day, working in exceptions.items():
        if not working:
            assert day.weekday() < 5
            assert kz_holidays.is_holiday(day) or day == date(2027, 4, 1), day
        else:
            assert day.weekday() >= 5
    assert exceptions[date(2026, 12, 19)] is True
    cal = root.find(f"{NS}Calendars").find(f"{NS}Calendar")
    by_day = {ex.find(f"{NS}TimePeriod").findtext(f"{NS}FromDate"): ex
              for ex in cal.find(f"{NS}Exceptions").findall(f"{NS}Exception")}
    rest_saturday = by_day["2026-12-19T00:00:00"]
    times = [(_txt(w, "FromTime"), _txt(w, "ToTime"))
             for w in rest_saturday.find(f"{NS}WorkingTimes").findall(f"{NS}WorkingTime")]
    assert times == [("08:00:00", "12:00:00"), ("13:00:00", "17:00:00")]
    assert rest_saturday.find(f"{NS}TimePeriod").findtext(f"{NS}ToDate") == "2026-12-19T23:59:00"
    assert _txt(by_day["2027-04-01T00:00:00"], "Name") == "Ручной праздник"
    assert _txt(_by_uid(root)[tail.id], "Finish") == "2027-04-05T17:00:00"


def test_production_days_called_once_with_window(monkeypatch):
    calls = _count(monkeypatch, "production_days")
    between = _count(monkeypatch, "working_days_between")
    add = _count(monkeypatch, "add_working_days")
    make_task(start_date=date(2026, 12, 1), due_date=date(2026, 12, 4))
    _xml(_get())
    assert [c[0] for c in calls] == [(date(2026, 12, 1), date(2026, 12, 4))]
    assert between == [] and add == []


def test_empty_window_skips_calendar(monkeypatch):
    calls = _count(monkeypatch, "production_days")
    make_task()
    root = _xml(_get())
    assert calls == []
    assert root.find(f"{NS}Calendars").find(f"{NS}Calendar").find(f"{NS}Exceptions") is None
    Task.objects.all().delete()
    far = make_task(start_date=date(2040, 3, 1), due_date=date(2040, 3, 9))
    root = _xml(_get())
    assert calls == []
    assert root.find(f"{NS}Calendars").find(f"{NS}Calendar").find(f"{NS}Exceptions") is None
    assert _txt(_by_uid(root)[far.id], "Duration") == "PT56H0M0S"


def test_percent_complete_and_active():
    normal = make_task(progress_percent=35)
    over = make_task()
    under = make_task()
    Task.objects.filter(pk=over.pk).update(progress_percent=150)
    Task.objects.filter(pk=under.pk).update(progress_percent=-5)
    done = make_task(status="done", progress_percent=40)
    cancelled = make_task(status="cancelled", progress_percent=10)
    tasks = _by_uid(_xml(_get()))
    assert _txt(tasks[normal.id], "PercentComplete") == "35"
    assert _txt(tasks[over.id], "PercentComplete") == "100"
    assert _txt(tasks[under.id], "PercentComplete") == "0"
    assert _txt(tasks[done.id], "PercentComplete") == "100"
    assert _txt(tasks[cancelled.id], "Active") == "0"
    for task in (normal, over, under, done):
        assert _txt(tasks[task.id], "Active") == "1"


def test_name_trim_escape_and_control_chars():
    long = make_task(key="LONG-1", summary="я" * 500)
    escaped = make_task(key="ESC-1", summary="<b>&\"'")
    control = make_task(key="CTL-1", summary="a\x0bb\x1fc")
    tasks = _by_uid(_xml(_get()))
    assert len(_txt(tasks[long.id], "Name")) == 255
    assert _txt(tasks[long.id], "Name").startswith("LONG-1 яяя")
    assert _txt(tasks[escaped.id], "Name") == "ESC-1 <b>&\"'"
    name = _txt(tasks[control.id], "Name")
    assert "\x0b" not in name and "\x1f" not in name
    assert name == "CTL-1 abc"


# ── AC-15…AC-18: иерархия и порядок ─────────────────────────────────────

def test_outline_hierarchy():
    parent = make_task(start_date=date(2026, 12, 1))
    child1 = make_task(parent=parent, start_date=date(2026, 12, 2))
    child2 = make_task(parent=parent, start_date=date(2026, 12, 3))
    grandchild = make_task(parent=child1, start_date=date(2026, 12, 2))
    second = make_task(start_date=date(2026, 12, 5))
    root = _xml(_get())
    rows = [(int(_txt(t, "UID")), _txt(t, "OutlineLevel"), _txt(t, "OutlineNumber"), _txt(t, "Summary"))
            for t in _tasks(root)]
    assert rows == [
        (parent.id, "1", "1", "1"),
        (child1.id, "2", "1.1", "1"),
        (grandchild.id, "3", "1.1.1", "0"),
        (child2.id, "2", "1.2", "0"),
        (second.id, "1", "2", "0"),
    ]


def test_parent_outside_selection():
    org = make_org()
    assign(COMPANY, HEAD_IT, "tasks", "full")
    hidden_parent = make_task(department_id=org.ops.id)
    child = make_task(department_id=org.it.id, parent=hidden_parent)
    deleted_parent = make_task(department_id=org.it.id, is_deleted=True)
    orphan = make_task(department_id=org.it.id, parent=deleted_parent)
    tasks = _by_uid(_xml(_get(headers=as_user(HEAD_IT))))
    for task in (child, orphan):
        assert _txt(tasks[task.id], "OutlineLevel") == "1"
        assert _txt(tasks[task.id], "Summary") == "0"
    assert hidden_parent.id not in tasks


def test_parent_loops():
    own = make_task()
    Task.objects.filter(pk=own.pk).update(parent_id=own.pk)
    a = make_task()
    b = make_task()
    Task.objects.filter(pk=a.pk).update(parent_id=b.pk)
    Task.objects.filter(pk=b.pk).update(parent_id=a.pk)
    x, y, z = make_task(), make_task(), make_task()
    Task.objects.filter(pk=x.pk).update(parent_id=z.pk)
    Task.objects.filter(pk=y.pk).update(parent_id=x.pk)
    Task.objects.filter(pk=z.pk).update(parent_id=y.pk)
    root = _xml(_get())
    uids = _uids(root)
    assert sorted(uids) == sorted([own.id, a.id, b.id, x.id, y.id, z.id])
    assert len(uids) == len(set(uids))
    tasks = _by_uid(root)
    assert _txt(tasks[own.id], "OutlineLevel") == "1"
    assert _txt(tasks[a.id], "OutlineLevel") == "1"
    assert _txt(tasks[b.id], "OutlineLevel") == "2"
    assert uids.index(a.id) + 1 == uids.index(b.id)
    assert _txt(tasks[x.id], "OutlineLevel") == "1"          # наименьший id кольца — корень


def test_row_order():
    late = make_task(start_date=date(2026, 12, 10))
    early = make_task(start_date=date(2026, 12, 1))
    undated = make_task()
    early_twin = make_task(start_date=date(2026, 12, 1))
    root = _xml(_get())
    assert _uids(root) == [early.id, early_twin.id, late.id, undated.id]
    assert [_txt(t, "ID") for t in _tasks(root)] == ["1", "2", "3", "4"]


# ── AC-19…AC-24: связи ──────────────────────────────────────────────────

def test_blocks_with_mirror_one_link():
    a, b = make_task(), make_task()
    link_service.create_link(source_id=a.id, target_id=b.id, link_type=LinkType.BLOCKS)
    assert TaskLink.objects.count() == 2
    tasks = _by_uid(_xml(_get()))
    links = tasks[b.id].findall(f"{NS}PredecessorLink")
    assert len(links) == 1
    assert _txt(links[0], "PredecessorUID") == str(a.id)
    assert _txt(links[0], "Type") == "1"
    assert _preds(tasks[a.id]) == []


def test_lonely_is_blocked_by():
    a, b = make_task(), make_task()
    TaskLink.objects.create(source=b, target=a, link_type=LinkType.IS_BLOCKED_BY)
    tasks = _by_uid(_xml(_get()))
    assert _preds(tasks[b.id]) == [a.id]
    assert _preds(tasks[a.id]) == []


def test_relates_duplicates_and_outside_links_skipped():
    org = make_org()
    assign(COMPANY, HEAD_IT, "tasks", "full")
    a = make_task(department_id=org.it.id)
    b = make_task(department_id=org.it.id)
    outside = make_task(department_id=org.ops.id)
    TaskLink.objects.create(source=a, target=b, link_type=LinkType.RELATES_TO)
    TaskLink.objects.create(source=b, target=a, link_type=LinkType.DUPLICATES)
    TaskLink.objects.create(source=outside, target=a, link_type=LinkType.BLOCKS)
    root = _xml(_get(headers=as_user(HEAD_IT)))
    assert _edges(root) == set()


def test_no_links_between_ancestor_and_descendant():
    grandparent = make_task(start_date=date(2026, 12, 1))
    parent = make_task(parent=grandparent, start_date=date(2026, 12, 2))
    child = make_task(parent=parent, start_date=date(2026, 12, 3))
    sibling = make_task(parent=parent, start_date=date(2026, 12, 4))
    TaskLink.objects.create(source=parent, target=child, link_type=LinkType.BLOCKS)
    TaskLink.objects.create(source=child, target=parent, link_type=LinkType.BLOCKS)
    TaskLink.objects.create(source=grandparent, target=child, link_type=LinkType.BLOCKS)
    TaskLink.objects.create(source=child, target=sibling, link_type=LinkType.BLOCKS)
    assert _edges(_xml(_get())) == {(child.id, sibling.id)}

    Task.objects.all().delete()
    org = make_org()
    assign(COMPANY, HEAD_IT, "tasks", "full")
    hidden = make_task(department_id=org.ops.id)
    former_child = make_task(department_id=org.it.id, parent=hidden)
    TaskLink.objects.create(source=hidden, target=former_child, link_type=LinkType.BLOCKS)
    assert _edges(_xml(_get(headers=as_user(HEAD_IT)))) == set()


def test_cycles_keep_forward_edges_only():
    # A ↔ B, без дат: A раньше B
    a, b = make_task(), make_task()
    TaskLink.objects.create(source=a, target=b, link_type=LinkType.BLOCKS)
    TaskLink.objects.create(source=a, target=b, link_type=LinkType.IS_BLOCKED_BY)   # → B blocks A
    root = _xml(_get())
    assert _edges(root) == {(a.id, b.id)}
    assert _acyclic(root)
    # те же задачи, B раньше A по дате начала
    Task.objects.filter(pk=b.pk).update(start_date=date(2026, 12, 1))
    Task.objects.filter(pk=a.pk).update(start_date=date(2026, 12, 10))
    root = _xml(_get())
    assert _edges(root) == {(b.id, a.id)}
    assert _acyclic(root)

    # A → B → C → A, и обратный порядок вставки даёт то же
    for reverse in (False, True):
        Task.objects.all().delete()
        x, y, z = make_task(), make_task(), make_task()
        pairs = [(x, y), (y, z), (z, x)]
        for src, dst in (reversed(pairs) if reverse else pairs):
            TaskLink.objects.create(source=src, target=dst, link_type=LinkType.BLOCKS)
        root = _xml(_get())
        assert _edges(root) == {(x.id, y.id), (y.id, z.id)}
        assert _acyclic(root)

    # A ↔ B плюс B → D наружу
    Task.objects.all().delete()
    a, b, d = make_task(), make_task(), make_task()
    TaskLink.objects.create(source=a, target=b, link_type=LinkType.BLOCKS)
    TaskLink.objects.create(source=b, target=a, link_type=LinkType.BLOCKS)
    TaskLink.objects.create(source=b, target=d, link_type=LinkType.BLOCKS)
    root = _xml(_get())
    assert _edges(root) == {(a.id, b.id), (b.id, d.id)}
    assert _acyclic(root)


def test_query_count_constant():
    def build(n):
        made = []
        for i in range(n):
            task = make_task(start_date=date(2026, 12, 1) + timedelta(days=i % 20),
                             due_date=date(2026, 12, 25),
                             assignee_id=7000 + i % 3,
                             parent=made[-1] if i % 4 and made else None)
            add_assignee(task, 7100 + i % 5, AssigneeRole.COLLABORATOR)
            if made:
                TaskLink.objects.create(source=made[-1], target=task, link_type=LinkType.BLOCKS)
            made.append(task)
        return made

    build(5)
    _get()                                   # прогрев кэша ServiceStatus
    with CaptureQueriesContext(connection) as small:
        assert _get().status_code == 200
    build(35)
    _get()
    with CaptureQueriesContext(connection) as large:
        assert _get().status_code == 200
    assert len(large) == len(small)


# ── AC-25, AC-33: исполнители ───────────────────────────────────────────

def test_resources_and_assignments():
    _user(7201, "Анна", "Первая")
    _user(7202, "Борис", "Второй")
    first = make_task(start_date=date(2026, 12, 1), assignee_id=7201)
    add_assignee(first, 7201)
    add_assignee(first, 7202, AssigneeRole.COLLABORATOR)
    second = make_task(start_date=date(2026, 12, 2), assignee_id=7201)
    ghost = make_task(start_date=date(2026, 12, 3), assignee_id=7999)
    root = _xml(_get())
    resources = root.find(f"{NS}Resources").findall(f"{NS}Resource")
    by_uid = {int(_txt(r, "UID")): r for r in resources}
    assert set(by_uid) == {7201, 7202, 7999}
    assert _txt(by_uid[7201], "Name") == "Анна Первая"
    assert _txt(by_uid[7999], "Name") == "Пользователь #7999"
    assert all(_txt(r, "Type") == "1" for r in resources)
    assignments = [(int(_txt(a, "UID")), int(_txt(a, "TaskUID")), int(_txt(a, "ResourceUID")),
                    _txt(a, "Units")) for a in root.find(f"{NS}Assignments").findall(f"{NS}Assignment")]
    assert assignments == [
        (1, first.id, 7201, "1"),
        (2, first.id, 7202, "1"),
        (3, second.id, 7201, "1"),
        (4, ghost.id, 7999, "1"),
    ]


def test_namesakes_order_deterministic():
    _user(7, "Иван", "Тёзка")
    _user(5, "Иван", "Тёзка")
    make_task(start_date=date(2026, 12, 1), assignee_id=7)
    make_task(start_date=date(2026, 12, 2), assignee_id=5)
    first = _get().content
    resources = ET.fromstring(first).find(f"{NS}Resources").findall(f"{NS}Resource")
    ids = {int(_txt(r, "UID")): int(_txt(r, "ID")) for r in resources}
    assert ids[5] < ids[7]
    assert _get().content == first


# ── AC-26, AC-27, AC-28: деградация, компания, путь ────────────────────

def test_refdata_disabled():
    make_task()                                   # без дат
    auth()
    ServiceStatus.objects.update_or_create(app_label="refdata", defaults={"enabled": False})
    assert _get().status_code == 200
    Task.objects.all().delete()
    make_task(start_date=date(2040, 3, 1), due_date=date(2040, 3, 9))
    assert _get().status_code == 200
    make_task(start_date=date(2026, 12, 1))
    resp = _get()
    assert resp.status_code == 503
    assert resp.json()["code"] == "service_disabled"
    assert resp.json()["service"] == "refdata"


def test_no_company_403_before_sql():
    make_task()
    auth()
    headers = {"HTTP_AUTHORIZATION": f"Bearer {token(is_superuser=True)}"}
    for query in ("", "assignee_id=abc"):
        with CaptureQueriesContext(connection) as ctx:
            resp = Client().get(f"{URL}?{query}", **headers)
        assert resp.status_code == 403
        assert resp.json()["code"] == "company_required"
        assert not any('"tasks_' in q["sql"] for q in ctx.captured_queries)


def test_route_resolves_to_export():
    assert resolve("/api/tasks/v1/tasks/export.mspdi.xml").func is views.export_tasks_mspdi


# ── AC-29: список не изменился ──────────────────────────────────────────

def test_list_default_page_unchanged():
    make_tasks(60)
    resp = Client().get(f"{BASE}/tasks/", **auth(admin_token()))
    assert resp.status_code == 200
    assert len(resp.json()) == 50
    assert Client().get(f"{BASE}/tasks/?limit=201", **auth(admin_token())).status_code == 422


def test_list_order_and_queries_unchanged():
    from django.utils import timezone
    rows = make_tasks(5)
    now = timezone.now()
    shifts = [3, 0, 4, 1, 2]
    for row, shift in zip(rows, shifts):
        Task.objects.filter(pk=row.pk).update(created_at=now - timedelta(hours=shift))
    admin = auth(admin_token())
    ids = [r["id"] for r in Client().get(f"{BASE}/tasks/", **admin).json()]
    expected = [row.pk for _, row in sorted(zip(shifts, rows), key=lambda p: p[0])]
    assert ids == expected
    bad = Client().get(f"{BASE}/tasks/?offset=-1&assignee_id=abc", **admin)
    assert bad.status_code == 422
    assert bad.json() == {"detail": [{"type": "value_error", "loc": ["query", "offset"],
                                      "msg": "Input should be greater than or equal to 0"}]}

    def grow(n):
        label = make_label()
        for _ in range(n):
            task = make_task(assignee_id=EMP_IT)
            add_assignee(task, EMP_DEV, AssigneeRole.COLLABORATOR)
            task.labels.add(label)
            make_task(parent=task)

    Task.objects.all().delete()
    grow(5)
    Client().get(f"{BASE}/tasks/", **admin)
    with CaptureQueriesContext(connection) as small:
        Client().get(f"{BASE}/tasks/", **admin)
    grow(20)
    Client().get(f"{BASE}/tasks/", **admin)
    with CaptureQueriesContext(connection) as large:
        Client().get(f"{BASE}/tasks/", **admin)
    assert len(large) == len(small)


# ── AC-30: порядок элементов по таблице §2.1 п.4а ──────────────────────

SCHEMA = {
    "Project": ["SaveVersion", "Name", "Title", "ScheduleFromStart", "StartDate", "CalendarUID",
                "DefaultStartTime", "DefaultFinishTime", "MinutesPerDay", "MinutesPerWeek",
                "DaysPerMonth", "Calendars", "Tasks", "Resources", "Assignments"],
    "Calendars": ["Calendar"],
    "Calendar": ["UID", "Name", "IsBaseCalendar", "IsBaselineCalendar", "BaseCalendarUID",
                 "WeekDays", "Exceptions"],
    "WeekDays": ["WeekDay"],
    "WeekDay": ["DayType", "DayWorking", "WorkingTimes"],
    "Exceptions": ["Exception"],
    "Exception": ["EnteredByOccurrences", "TimePeriod", "Occurrences", "Name", "Type",
                  "DayWorking", "WorkingTimes"],
    "TimePeriod": ["FromDate", "ToDate"],
    "WorkingTimes": ["WorkingTime"],
    "WorkingTime": ["FromTime", "ToTime"],
    "Tasks": ["Task"],
    "Task": ["UID", "ID", "Name", "Active", "Manual", "OutlineNumber", "OutlineLevel", "Start",
             "Finish", "Duration", "ManualStart", "ManualFinish", "ManualDuration",
             "DurationFormat", "Estimated", "Summary", "PercentComplete", "PredecessorLink"],
    "PredecessorLink": ["PredecessorUID", "Type", "CrossProject", "LinkLag", "LagFormat"],
    "Resources": ["Resource"],
    "Resource": ["UID", "ID", "Name", "Type"],
    "Assignments": ["Assignment"],
    "Assignment": ["UID", "TaskUID", "ResourceUID", "Units"],
}
LEAVES = {"SaveVersion", "Name", "Title", "ScheduleFromStart", "StartDate", "CalendarUID",
          "DefaultStartTime", "DefaultFinishTime", "MinutesPerDay", "MinutesPerWeek",
          "DaysPerMonth", "UID", "IsBaseCalendar", "IsBaselineCalendar", "BaseCalendarUID",
          "DayType", "DayWorking", "EnteredByOccurrences", "Occurrences", "Type", "FromDate",
          "ToDate", "FromTime", "ToTime", "ID", "Active", "Manual", "OutlineNumber",
          "OutlineLevel", "Start", "Finish", "Duration", "ManualStart", "ManualFinish",
          "ManualDuration", "DurationFormat", "Estimated", "Summary", "PercentComplete",
          "PredecessorUID", "CrossProject", "LinkLag", "LagFormat", "TaskUID", "ResourceUID",
          "Units"}


def _local(el: ET.Element) -> str:
    assert el.tag.startswith(NS), el.tag
    return el.tag[len(NS):]


def _check_order(el: ET.Element) -> None:
    name = _local(el)
    children = list(el)
    if name in LEAVES and name not in SCHEMA:
        assert not children, name
        return
    assert name in SCHEMA, f"элемент вне таблицы: {name}"
    allowed = SCHEMA[name]
    indexes = []
    for child in children:
        tag = _local(child)
        assert tag in allowed, f"{tag} не на месте в {name}"
        indexes.append(allowed.index(tag))
        _check_order(child)
    assert indexes == sorted(indexes), name


def test_element_order_matches_schema_table():
    _user(7301, "Вера", "Исполнитель")
    parent = make_task(start_date=date(2026, 12, 1), due_date=date(2026, 12, 18),
                       assignee_id=7301)
    child = make_task(parent=parent, start_date=date(2026, 12, 14), due_date=date(2026, 12, 17))
    undated = make_task()
    _prod_day(date(2026, 12, 12), "working")
    TaskLink.objects.create(source=undated, target=child, link_type=LinkType.BLOCKS)
    root = _xml(_get())
    _check_order(root)
    assert [_local(c) for c in root][-4:] == ["Calendars", "Tasks", "Resources", "Assignments"]
    week = root.find(f"{NS}Calendars").find(f"{NS}Calendar").find(f"{NS}WeekDays")
    assert [_txt(w, "DayType") for w in week.findall(f"{NS}WeekDay")] == [str(n) for n in range(1, 8)]
    cal = root.find(f"{NS}Calendars").find(f"{NS}Calendar")
    for el in list(week) + cal.find(f"{NS}Exceptions").findall(f"{NS}Exception"):
        has_times = el.find(f"{NS}WorkingTimes") is not None
        assert has_times == (_txt(el, "DayWorking") == "1")
    tasks = _by_uid(root)
    for tag in ("Start", "Finish", "ManualStart", "ManualFinish", "ManualDuration"):
        assert tasks[undated.id].find(f"{NS}{tag}") is None
    for link in root.iter(f"{NS}PredecessorLink"):
        assert [_local(c) for c in link] == SCHEMA["PredecessorLink"]

    Task.objects.all().delete()
    make_task()
    root = _xml(_get())
    _check_order(root)
    assert [_local(c) for c in root][-4:] == ["Calendars", "Tasks", "Resources", "Assignments"]
    assert list(root.find(f"{NS}Resources")) == []
    assert list(root.find(f"{NS}Assignments")) == []


# ── AC-31: производительность и рекурсия (render без БД) ───────────────

def _calendar_rows(lo: date, hi: date) -> list[dict]:
    rows, day, cum = [], lo, 0
    while day <= hi:
        working = day.weekday() < 5 and not kz_holidays.is_holiday(day)
        if day == date(2027, 6, 5):            # рабочая суббота
            working = True
        cum += working
        rows.append({"date": day, "day_type": "working" if working else (
            "holiday" if day.weekday() < 5 else "weekend"),
            "note": None, "working_days_since_epoch": cum})
        day += timedelta(days=1)
    return rows


def _row(task_id, **over):
    fields = {"id": task_id, "key": f"S-{task_id}", "summary": "синтетика", "status": "todo",
              "progress_percent": 0, "parent_id": None, "start_date": None, "due_date": None,
              "estimated_working_days": None, "user_ids": ()}
    fields.update(over)
    return mspdi_export.TaskRow(**fields)


def test_render_deep_chain_without_recursion():
    rows = [_row(1, start_date=date(2026, 12, 1), due_date=date(2026, 12, 4))]
    for n in range(2, 5001):
        rows.append(_row(n, parent_id=n - 1, start_date=date(2026, 12, 1),
                         due_date=date(2026, 12, 4)))
    data = mspdi_export.ExportData(tasks=rows, links=[], names={},
                                   calendar=_calendar_rows(date(2026, 12, 1), date(2026, 12, 4)))
    started = time.perf_counter()
    root = ET.fromstring(mspdi_export.render(data, TODAY))
    assert time.perf_counter() - started < 10
    levels = [int(_txt(t, "OutlineLevel")) for t in _tasks(root)]
    assert levels == list(range(1, 5001))


def test_render_5000_tasks_under_10s():
    rng = random.Random(20261201)
    rows = []
    for n in range(1, 2501):
        rows.append(_row(n, start_date=date(2026, 1, 1), due_date=date(2125, 12, 31)))
    for n in range(2501, 5001):
        rows.append(_row(n, start_date=date(2026, 1, 1) + timedelta(days=n % 400),
                         estimated_working_days=3650))
    links = []
    for _ in range(20_000):
        a, b = rng.randint(1, 5000), rng.randint(1, 5000)
        if a != b:
            links.append((a, b, rng.choice(["blocks", "is_blocked_by"])))
    lo, hi = date(2026, 1, 1), mspdi_export._shift(TODAY, 1826)
    data = mspdi_export.ExportData(tasks=rows, links=links, names={},
                                   calendar=_calendar_rows(lo, hi))
    started = time.perf_counter()
    raw = mspdi_export.render(data, TODAY)
    assert time.perf_counter() - started < 10
    root = ET.fromstring(raw)
    assert len(_tasks(root)) == 5000
    assert _edges(root)
    assert _acyclic(root)


def test_working_day_helpers_match_naive():
    lo, hi = date(2026, 3, 1), date(2027, 9, 30)
    cal = mspdi_export.WorkCalendar.from_rows(_calendar_rows(lo, hi))
    empty = mspdi_export.WorkCalendar.from_rows(None)
    rng = random.Random(20261201)

    def naive_count(c, a, b):
        return sum(1 for n in range((b - a).days + 1) if c.is_working(a + timedelta(days=n)))

    def naive_nth(c, s, e):
        cap = mspdi_export._shift(s, 3 * e + 30)
        day, got = s, 0
        while day <= cap:
            if c.is_working(day):
                got += 1
                if got == e:
                    return day
            day += timedelta(days=1)
        return None

    for i in range(500):
        c = cal if i % 5 else empty
        kind = i % 3
        if kind == 0:                                   # внутри окна
            a = lo + timedelta(days=rng.randint(0, (hi - lo).days))
        elif kind == 1:                                 # через границу
            a = lo - timedelta(days=rng.randint(1, 60))
        else:                                           # снаружи
            a = hi + timedelta(days=rng.randint(1, 400))
        b = a + timedelta(days=rng.randint(0, 700))
        e = rng.randint(1, 300)
        assert mspdi_export.working_days(a, b, c) == naive_count(c, a, b), (a, b)
        assert mspdi_export.nth_working_day(a, e, c) == naive_nth(c, a, e), (a, e)
    assert mspdi_export.working_days(date(2026, 12, 5), date(2026, 12, 1), cal) == 0


# ── AC-32: края дат ─────────────────────────────────────────────────────

def test_date_edges_no_overflow(monkeypatch):
    calls = _count(monkeypatch, "production_days")
    cases = [
        {"start_date": date(9999, 12, 20), "estimated_working_days": 3650},
        {"due_date": date(9999, 12, 31)},
        {"start_date": date(1, 1, 1), "due_date": date(1, 1, 1)},
    ]
    for fields in cases:
        Task.objects.all().delete()
        task = make_task(**fields)
        root = _xml(_get())
        assert task.id in _by_uid(root)
    assert calls == []
    Task.objects.all().delete()
    far = make_task(**cases[0])
    for fields in cases[1:]:
        make_task(**fields)
    root = _xml(_get())
    assert _txt(_by_uid(root)[far.id], "Finish") == "9999-12-20T17:00:00"
    assert [c[0] for c in calls] == [(TODAY - timedelta(days=1826), TODAY + timedelta(days=1826))]
