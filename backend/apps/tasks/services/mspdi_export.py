"""Выгрузка задач в MS Project — файл MSPDI (волна 4, п.9; спека §2.1).

Два слоя:

* ``collect(qs) -> ExportData`` — единственное место с запросами к БД:
  задачи (с исполнителями одной предвыборкой), связи одной выборкой, имена
  людей одной волной ``hydration.user_briefs`` и не больше одного вызова
  ``refdata.production_days`` на окно дат файла. Число SQL не зависит от
  числа задач.
* ``render(data, today) -> bytes`` — чистая сборка XML без БД и без
  ``refdata``: так предел и скорость (5000 задач, 20 000 связей)
  проверяются без базы.

Правила, на которых держится файл:

* **Ручное планирование.** ``Manual`` 1 и ``ManualStart``/``ManualFinish`` —
  даты остаются такими, как в системе, MS Project не пересчитывает их от
  связей. Длительность — рабочие дни отрезка по календарю САМОГО файла
  (базовая неделя пн–пт плюс исключения окна), поэтому MS Project, пересчитав
  её, получит то же число.
* **Календарь читается один раз.** Окно ``W`` — от самой ранней даты задач до
  самой поздней (с потолком ``start + 3·e + 30`` у задач с оценкой), но не
  дальше ±1826 дней от сегодня. Внутри окна день рабочий по
  ``production_days``, вне — по базовой неделе. Рабочие дни отрезка
  считаются без обхода дней задачи: вне окна — закрытой формулой по неделям,
  внутри — префиксными суммами и ``bisect`` (``WorkCalendar``).
* **Даты не переполняются.** Сдвиг даты — только ``_shift`` (зажим в
  ``date.min…date.max``); прямых ``d + timedelta`` в модуле нет.
* **Обходы без рекурсии.** Кольца родителей, лес, номера ``OutlineNumber``,
  метки входа и выхода и компоненты сильной связности (Косарайю) — явным
  стеком: цепочка вложенности из 5000 задач законна, а предел рекурсии
  Python — 1000.
* **Связи без циклов и без «предок — потомок».** MS Project не принимает ни
  того, ни другого. Ребро внутри компоненты сильной связности остаётся,
  только если предшественник стоит раньше в порядке строк — итог ацикличен и
  не зависит от порядка выборки связей.
* **Порядок элементов — по ``xsd:sequence`` схемы MSPDI** (таблица спеки
  §2.1 п.4а); тест держит её копию.

XML модуль только СОБИРАЕТ (``xml.etree.ElementTree``), чужого XML не
разбирает, поэтому ``defusedxml`` не нужен. Теги — без пространства имён, у
корня — обычный атрибут ``xmlns``: так сериализатор не пишет префиксов
``ns0:`` и не зависит от глобального ``register_namespace``.
"""

from __future__ import annotations

import re
import xml.etree.ElementTree as ET
from bisect import bisect_left
from dataclasses import dataclass, field
from datetime import date

from django.db.models import Q
from django.utils import timezone

from apps.refdata import interface as refdata

from ..models import LinkType, Status, TaskLink
from . import hydration

EXPORT_LIMIT = 5000
NAMESPACE = "http://schemas.microsoft.com/project"
HORIZON_DAYS = 1826                       # 5 лет — днями, у 29 февраля замены года нет
MAX_ESTIMATE = 3650                       # тот же предел, что у ``add_working_days``
NAME_LIMIT = 255                          # текстовое поле MS Project
CALENDAR_NAME = "Производственный календарь РК"
WORKING_DAY_TYPES = frozenset({"working", "short"})
DAY_START, DAY_FINISH = "T08:00:00", "T17:00:00"
WORKING_TIMES = (("08:00:00", "12:00:00"), ("13:00:00", "17:00:00"))

_INVALID_XML = re.compile("[\x00-\x08\x0b\x0c\x0e-\x1f\ud800-\udfff￾￿]")
_MIN_ORD, _MAX_ORD = date.min.toordinal(), date.max.toordinal()


def today() -> date:
    """«Сегодня» модуля — окно календаря, шапка и имя файла. Тесты подменяют
    именно её (``monkeypatch.setattr(mspdi_export, "today", …)``)."""
    return timezone.localdate()


def file_name() -> str:
    return f"tasks-{today():%Y-%m-%d}.xml"


def _shift(d: date, n: int) -> date:
    """``d`` плюс ``n`` дней, зажатое в ``date.min…date.max``."""
    return date.fromordinal(min(max(d.toordinal() + n, _MIN_ORD), _MAX_ORD))


# ── календарь ───────────────────────────────────────────────────────────

def _weekdays_through(ordinal: int) -> int:
    """Будни (пн–пт) среди дней с порядковыми номерами 1…``ordinal``.
    День 1 (0001-01-01) — понедельник, поэтому неделя начинается с него."""
    if ordinal <= 0:
        return 0
    weeks, rest = divmod(ordinal, 7)
    return weeks * 5 + min(rest, 5)


def _nth_weekday_ordinal(count: int) -> int:
    """Порядковый номер дня, на котором ``_weekdays_through`` впервые
    достигает ``count`` (≥ 1)."""
    weeks, rest = divmod(count, 5)
    if rest == 0:
        return weeks * 7 - 2                     # пятница недели ``weeks``
    return weeks * 7 + rest


@dataclass(frozen=True)
class WorkCalendar:
    """Правило дня ``is_working`` и счёт рабочих дней (спека §2.1 п.5).

    Внутри окна ``lo…hi`` — флаги дней из ``production_days``, вне окна (и
    при пустом окне — везде) — пн–пт. ``prefix[k]`` — рабочих дней среди
    первых ``k`` дней окна."""

    lo: int | None = None                  # порядковые номера границ окна
    hi: int | None = None
    flags: tuple[bool, ...] = ()
    prefix: tuple[int, ...] = (0,)
    rows: tuple[dict, ...] = ()

    @classmethod
    def from_rows(cls, rows: list[dict] | None) -> "WorkCalendar":
        if not rows:
            return cls()
        flags = tuple(row["day_type"] in WORKING_DAY_TYPES for row in rows)
        prefix = [0]
        for flag in flags:                       # единственный проход по дням
            prefix.append(prefix[-1] + flag)
        return cls(lo=rows[0]["date"].toordinal(), hi=rows[-1]["date"].toordinal(),
                   flags=flags, prefix=tuple(prefix), rows=tuple(rows))

    @property
    def empty(self) -> bool:
        return self.lo is None

    def _inside(self, ordinal: int) -> bool:
        return self.lo is not None and self.lo <= ordinal <= self.hi

    def is_working(self, day: date) -> bool:
        ordinal = day.toordinal()
        if self._inside(ordinal):
            return self.flags[ordinal - self.lo]
        return day.weekday() < 5

    def count(self, a: int, b: int) -> int:
        """Рабочие дни отрезка порядковых номеров ``a…b`` включительно."""
        if a > b:
            return 0
        if self.lo is None or b < self.lo or a > self.hi:
            return _weekdays_through(b) - _weekdays_through(a - 1)
        total = 0
        if a < self.lo:
            total += _weekdays_through(self.lo - 1) - _weekdays_through(a - 1)
        if b > self.hi:
            total += _weekdays_through(b) - _weekdays_through(self.hi)
        i, j = max(a, self.lo) - self.lo, min(b, self.hi) - self.lo
        return total + self.prefix[j + 1] - self.prefix[i]

    def nth(self, start: int, count: int) -> int | None:
        """Порядковый номер дня, на котором счёт от ``start`` (включительно)
        набирает ``count`` рабочих дней; ``None`` — за ``date.max``."""
        remaining, cur = count, start

        def weekly(from_ordinal: int, need: int) -> int:
            return _nth_weekday_ordinal(_weekdays_through(from_ordinal - 1) + need)

        if self.lo is not None and cur < self.lo:
            before = self.count(cur, self.lo - 1)
            if before >= remaining:
                return weekly(cur, remaining)
            remaining -= before
            cur = self.lo
        if self._inside(cur):
            i = cur - self.lo
            inside = self.prefix[-1] - self.prefix[i]
            if inside >= remaining:
                k = bisect_left(self.prefix, self.prefix[i] + remaining)
                return self.lo + k - 1
            remaining -= inside
            cur = self.hi + 1
        result = weekly(cur, remaining)
        return result if result <= _MAX_ORD else None


_BASE = WorkCalendar()


def working_days(a: date, b: date, cal: WorkCalendar = _BASE) -> int:
    """Рабочие дни отрезка ``a…b`` включительно (0 — перевёрнутый)."""
    return cal.count(a.toordinal(), b.toordinal())


def nth_working_day(s: date, e: int, cal: WorkCalendar = _BASE) -> date | None:
    """День, на котором счёт от ``s`` набирает ``e`` рабочих дней; ``None`` —
    не набирает до ``_shift(s, 3·e + 30)`` включительно (как у
    ``add_working_days``) или упирается в ``date.max``."""
    found = cal.nth(s.toordinal(), e)
    if found is None or found > _shift(s, 3 * e + 30).toordinal():
        return None
    return date.fromordinal(found)


# ── данные ──────────────────────────────────────────────────────────────

@dataclass(frozen=True)
class TaskRow:
    id: int
    key: str
    summary: str
    status: str
    progress_percent: int
    parent_id: int | None
    start_date: date | None
    due_date: date | None
    estimated_working_days: int | None
    user_ids: tuple[int, ...] = ()


@dataclass
class ExportData:
    tasks: list[TaskRow]
    links: list[tuple[int, int, str]] = field(default_factory=list)
    names: dict[int, str] = field(default_factory=dict)
    calendar: list[dict] | None = None


def _estimate(row: TaskRow) -> int | None:
    e = row.estimated_working_days
    return e if e is not None and 1 <= e <= MAX_ESTIMATE else None


def _window(rows: list[TaskRow], now: date) -> tuple[date, date] | None:
    """Окно ``W`` (спека §2.1 п.5) или ``None`` — пустое."""
    lows, highs = [], []
    for row in rows:
        for d in (row.start_date, row.due_date):
            if d is not None:
                lows.append(d)
                highs.append(d)
        e = _estimate(row)
        if row.start_date is not None and row.due_date is None and e is not None:
            highs.append(_shift(row.start_date, 3 * e + 30))
    if not lows:
        return None
    lo = max(min(lows), _shift(now, -HORIZON_DAYS))
    hi = min(max(highs), _shift(now, HORIZON_DAYS))
    return (lo, hi) if lo <= hi else None


def collect(qs) -> ExportData:
    """Все запросы выгрузки: задачи, связи, имена, календарь."""
    tasks = list(qs.order_by()
                 .only("id", "key", "summary", "status", "progress_percent", "parent",
                       "start_date", "due_date", "estimated_working_days", "assignee_id")
                 .prefetch_related("assignees"))
    rows = []
    people: set[int] = set()
    for task in tasks:
        users = {a.user_id for a in task.assignees.all()}
        if task.assignee_id is not None:
            users.add(task.assignee_id)
        people |= users
        rows.append(TaskRow(
            id=task.id, key=task.key, summary=task.summary, status=task.status,
            progress_percent=task.progress_percent, parent_id=task.parent_id,
            start_date=task.start_date, due_date=task.due_date,
            estimated_working_days=task.estimated_working_days,
            user_ids=tuple(sorted(users))))
    ids = [row.id for row in rows]
    links: list[tuple[int, int, str]] = []
    if ids:
        links = list(TaskLink.objects
                     .filter(Q(source_id__in=ids) | Q(target_id__in=ids))
                     .filter(link_type__in=(LinkType.BLOCKS, LinkType.IS_BLOCKED_BY))
                     .values_list("source_id", "target_id", "link_type"))
    briefs = hydration.user_briefs(people)
    names = {uid: hydration.user_name(briefs, uid) for uid in people}
    names = {uid: name for uid, name in names.items() if name}
    window = _window(rows, today())
    calendar = refdata.production_days(*window) if window is not None else None
    return ExportData(tasks=rows, links=links, names=names, calendar=calendar)


# ── сборка ──────────────────────────────────────────────────────────────

def _clean(text: str | None, limit: int | None = None) -> str:
    value = _INVALID_XML.sub("", text or "")
    return value[:limit] if limit is not None else value


def _sub(parent: ET.Element, tag: str, text=None) -> ET.Element:
    el = ET.SubElement(parent, tag)
    if text is not None:
        el.text = str(text)
    return el


def _working_times(parent: ET.Element) -> None:
    times = _sub(parent, "WorkingTimes")
    for start, finish in WORKING_TIMES:
        slot = _sub(times, "WorkingTime")
        _sub(slot, "FromTime", start)
        _sub(slot, "ToTime", finish)


def _hours(days: int) -> str:
    return f"PT{8 * days}H0M0S"


def _forest(rows: list[TaskRow]) -> tuple[list[int], dict[int, list[int]]]:
    """Корни и дети: родитель вне выборки и родитель-сам-себе — корень,
    кольцо родителей рвётся на наименьшем ``id``. Без рекурсии."""
    ids = {row.id for row in rows}
    parent = {row.id: (row.parent_id if row.parent_id in ids and row.parent_id != row.id
                       else None) for row in rows}
    state: dict[int, int] = {}                 # 1 — на текущем пути, 2 — разобран
    for start in parent:
        if start in state:
            continue
        path, node = [], start
        while node is not None and node not in state:
            state[node] = 1
            path.append(node)
            node = parent[node]
        if node is not None and state[node] == 1:
            ring = path[path.index(node):]
            parent[min(ring)] = None
        for item in path:
            state[item] = 2
    roots, children = [], {row.id: [] for row in rows}
    for row in rows:
        p = parent[row.id]
        (roots if p is None else children[p]).append(row.id)
    return roots, children


def _order_key(row: TaskRow):
    s = row.start_date or row.due_date
    return (s is None, s or date.min, row.id)


def _strongly_connected(nodes: list[int], adj: dict[int, list[int]]) -> dict[int, int]:
    """Косарайю без рекурсии: узел → представитель компоненты."""
    radj: dict[int, list[int]] = {}
    for v, outs in adj.items():
        for w in outs:
            radj.setdefault(w, []).append(v)
    visited: set[int] = set()
    finish: list[int] = []
    for n in nodes:
        if n in visited:
            continue
        visited.add(n)
        stack = [(n, iter(adj.get(n, ())))]
        while stack:
            v, it = stack[-1]
            for w in it:
                if w not in visited:
                    visited.add(w)
                    stack.append((w, iter(adj.get(w, ()))))
                    break
            else:
                stack.pop()
                finish.append(v)
    comp: dict[int, int] = {}
    for n in reversed(finish):
        if n in comp:
            continue
        comp[n] = n
        stack = [n]
        while stack:
            v = stack.pop()
            for w in radj.get(v, ()):
                if w not in comp:
                    comp[w] = n
                    stack.append(w)
    return comp


def render(data: ExportData, today: date) -> bytes:
    """Файл MSPDI из собранных данных; без БД и без ``refdata``."""
    cal = WorkCalendar.from_rows(data.calendar)
    rows = {row.id: row for row in data.tasks}

    # иерархия и порядок строк: обход леса в глубину, родитель перед детьми
    roots, children = _forest(data.tasks)
    key = {tid: _order_key(rows[tid]) for tid in rows}
    roots.sort(key=key.__getitem__)
    for kids in children.values():
        kids.sort(key=key.__getitem__)
    order: list[int] = []
    level: dict[int, int] = {}
    number: dict[int, str] = {}
    tin: dict[int, int] = {}
    tout: dict[int, int] = {}
    timer = 0
    for n, tid in enumerate(roots, 1):
        number[tid], level[tid] = str(n), 1
    stack: list[tuple[int, bool]] = [(tid, False) for tid in reversed(roots)]
    while stack:
        tid, leaving = stack.pop()
        if leaving:
            tout[tid] = timer
            timer += 1
            continue
        tin[tid] = timer
        timer += 1
        order.append(tid)
        stack.append((tid, True))
        kids = children[tid]
        for n, child in enumerate(kids, 1):
            number[child] = f"{number[tid]}.{n}"
            level[child] = level[tid] + 1
        stack.extend((child, False) for child in reversed(kids))
    position = {tid: i for i, tid in enumerate(order)}

    def related(u: int, v: int) -> bool:
        return ((tin[u] < tin[v] and tout[v] <= tout[u])
                or (tin[v] < tin[u] and tout[u] <= tout[v]))

    # связи: предшественник → последователь, без предков и без циклов
    edges: set[tuple[int, int]] = set()
    for source, target, link_type in data.links:
        if link_type == LinkType.BLOCKS:
            u, v = source, target
        elif link_type == LinkType.IS_BLOCKED_BY:
            u, v = target, source
        else:
            continue
        if u == v or u not in rows or v not in rows or related(u, v):
            continue
        edges.add((u, v))
    adj: dict[int, list[int]] = {}
    for u, v in edges:
        adj.setdefault(u, []).append(v)
    comp = _strongly_connected(sorted(adj), adj)
    predecessors: dict[int, list[int]] = {}
    for u, v in edges:
        if comp.get(u, u) != comp.get(v, v) or position[u] < position[v]:
            predecessors.setdefault(v, []).append(u)

    # даты
    dates: dict[int, tuple[date, date, int] | None] = {}
    durations: dict[int, int] = {}
    for tid, row in rows.items():
        e = _estimate(row)
        s = row.start_date or row.due_date
        if s is None:
            dates[tid] = None
            durations[tid] = e if e is not None else 1
            continue
        if row.due_date is not None:
            f = row.due_date
        elif e is not None:
            f = nth_working_day(row.start_date, e, cal) or s
        else:
            f = s
        d = max(1, working_days(s, f, cal))
        dates[tid] = (s, f, d)
        durations[tid] = d

    root = ET.Element("Project")
    root.set("xmlns", NAMESPACE)
    starts = [v[0] for v in dates.values() if v is not None]
    title = f"Задачи — {today:%d.%m.%Y}"
    _sub(root, "SaveVersion", 14)
    _sub(root, "Name", title)
    _sub(root, "Title", title)
    _sub(root, "ScheduleFromStart", 1)
    _sub(root, "StartDate", (min(starts) if starts else today).isoformat() + DAY_START)
    _sub(root, "CalendarUID", 1)
    _sub(root, "DefaultStartTime", "08:00:00")
    _sub(root, "DefaultFinishTime", "17:00:00")
    _sub(root, "MinutesPerDay", 480)
    _sub(root, "MinutesPerWeek", 2400)
    _sub(root, "DaysPerMonth", 20)

    calendars = _sub(root, "Calendars")
    calendar = _sub(calendars, "Calendar")
    _sub(calendar, "UID", 1)
    _sub(calendar, "Name", CALENDAR_NAME)
    _sub(calendar, "IsBaseCalendar", 1)
    _sub(calendar, "IsBaselineCalendar", 0)
    _sub(calendar, "BaseCalendarUID", -1)
    week = _sub(calendar, "WeekDays")
    for day_type in range(1, 8):               # 1 — воскресенье … 7 — суббота
        working = 2 <= day_type <= 6
        weekday = _sub(week, "WeekDay")
        _sub(weekday, "DayType", day_type)
        _sub(weekday, "DayWorking", int(working))
        if working:
            _working_times(weekday)
    exceptions = None
    for calendar_row, working in zip(cal.rows, cal.flags):
        day = calendar_row["date"]
        if working == (day.weekday() < 5):
            continue
        if exceptions is None:
            exceptions = _sub(calendar, "Exceptions")
        exception = _sub(exceptions, "Exception")
        _sub(exception, "EnteredByOccurrences", 0)
        period = _sub(exception, "TimePeriod")
        _sub(period, "FromDate", day.isoformat() + "T00:00:00")
        _sub(period, "ToDate", day.isoformat() + "T23:59:00")
        _sub(exception, "Occurrences", 1)
        _sub(exception, "Name", _clean(calendar_row.get("note"), NAME_LIMIT)
             or ("Рабочий день" if working else "Нерабочий день"))
        _sub(exception, "Type", 1)
        _sub(exception, "DayWorking", int(working))
        if working:
            _working_times(exception)

    tasks = _sub(root, "Tasks")
    for tid in order:
        row = rows[tid]
        task = _sub(tasks, "Task")
        _sub(task, "UID", row.id)
        _sub(task, "ID", position[tid] + 1)
        _sub(task, "Name", _clean(f"{row.key} {row.summary}")[:NAME_LIMIT])
        _sub(task, "Active", 0 if row.status == Status.CANCELLED else 1)
        span = dates[tid]
        _sub(task, "Manual", 1 if span is not None else 0)
        _sub(task, "OutlineNumber", number[tid])
        _sub(task, "OutlineLevel", level[tid])
        duration = _hours(durations[tid])
        if span is not None:
            start, finish = span[0].isoformat() + DAY_START, span[1].isoformat() + DAY_FINISH
            _sub(task, "Start", start)
            _sub(task, "Finish", finish)
            _sub(task, "Duration", duration)
            _sub(task, "ManualStart", start)
            _sub(task, "ManualFinish", finish)
            _sub(task, "ManualDuration", duration)
        else:
            _sub(task, "Duration", duration)
        _sub(task, "DurationFormat", 7)
        _sub(task, "Estimated", 1 if span is None else 0)
        _sub(task, "Summary", 1 if children[tid] else 0)
        percent = 100 if row.status == Status.DONE else min(max(row.progress_percent or 0, 0), 100)
        _sub(task, "PercentComplete", percent)
        for pred in sorted(predecessors.get(tid, ()), key=position.__getitem__):
            link = _sub(task, "PredecessorLink")
            _sub(link, "PredecessorUID", pred)
            _sub(link, "Type", 1)
            _sub(link, "CrossProject", 0)
            _sub(link, "LinkLag", 0)
            _sub(link, "LagFormat", 7)

    people = sorted({uid for row in data.tasks for uid in row.user_ids},
                    key=lambda uid: (data.names.get(uid) or f"Пользователь #{uid}", uid))
    resources = _sub(root, "Resources")
    for n, uid in enumerate(people, 1):
        resource = _sub(resources, "Resource")
        _sub(resource, "UID", uid)
        _sub(resource, "ID", n)
        _sub(resource, "Name", _clean(data.names.get(uid) or f"Пользователь #{uid}", NAME_LIMIT))
        _sub(resource, "Type", 1)
    assignments = _sub(root, "Assignments")
    uid = 0
    for tid in order:
        for user_id in sorted(set(rows[tid].user_ids)):
            uid += 1
            assignment = _sub(assignments, "Assignment")
            _sub(assignment, "UID", uid)
            _sub(assignment, "TaskUID", tid)
            _sub(assignment, "ResourceUID", user_id)
            _sub(assignment, "Units", 1)

    return ET.tostring(root, encoding="utf-8", xml_declaration=True)
