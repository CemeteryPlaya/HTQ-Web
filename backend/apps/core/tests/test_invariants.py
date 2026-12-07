"""R0 (remediation plan) — three reflection-based meta-tests for the
platform's three load-bearing invariants.

Why this file exists (see ``docs/superpowers/plans/
2026-07-20-remediation-phases-2-3-findings.md``, ``## R0``): today each
invariant is held together by author discipline and manual cross-checking —
a route sweep is a hand-typed list of tuples, the ``require_service()`` guard
in a task and ``ServiceGatedAdminMixin`` on a ``ModelAdmin`` are conventions
nothing enforces. That is exactly how ``apps.media_files`` ended up with no
``admin.py`` at all (models silently unregistered, un-gated) without a single
test failing — only caught by manual review. With three domain apps that is
survivable; it will not be with nine. These tests turn "please remember to…"
into "CI will not let you forget":

1. Every ``@shared_task`` in a domain app's ``tasks.py`` must open with
   ``require_service("<service>")`` as its first executable statement
   (``inspect``/``ast``-verified, not string-matched).
2. Every domain ``ModelAdmin`` registered with ``django.contrib.admin.site``
   must mix in ``ServiceGatedAdminMixin`` (``ServiceStatus`` excepted — the
   anti-lockout switch, see ``apps/core/admin.py``'s module docstring).
3. Every concrete URL Django's own resolver has registered under a gated
   prefix (``PREFIX_TO_SERVICE``) 503s the instant that service is disabled
   — built from ``get_resolver()``, not a maintained list, so an added route
   under an existing gated prefix is swept automatically.

All three discover their targets reflectively (app registry / admin registry
/ URL resolver) rather than importing a hardcoded list of app names, so a
7th/8th/9th domain app is covered the day its ``tasks.py``/``admin.py``/
``urls.py`` lands, with zero edits here.

Known, documented gaps get carved out explicitly below (not silently
skipped) via ``_KNOWN_UNREGISTERED``, each entry TODO-annotated with the
remediation step that closes it. ``media_files`` was the one entry there
until R2 landed ``apps/media_files/admin.py``; the set is empty as of R2, so
test 2 now enforces "every domain app WITH AT LEAST ONE MODEL has SOME
registered, gated admin" with zero carve-outs. An empty scaffold app (prep
4.0, PLAN.md §5 — a domain app installed but with no models yet) is skipped
until it defines its first model, so registering the five migration apps up
front doesn't trip this test. As each future gap closes, delete its
allow-list entry; the moment nobody does, the sweep fails again and stays honest.
"""

from __future__ import annotations

import ast
import importlib
import importlib.util
import inspect
import pathlib
import re
import textwrap
import uuid as uuid_module

import pytest
from celery.app.task import Task as CeleryTask
from django.apps import apps as django_apps
from django.conf import settings as django_settings
from django.contrib import admin
from django.core.cache import cache
from django.test import Client
from django.urls import get_resolver
from django.urls.resolvers import URLResolver

from pydantic import BaseModel as PydanticBaseModel

from apps.core.models import ServiceStatus
from htqweb.date_rules import DATE_PAIRS, OrderedDates
from htqweb.admin_gate import ServiceGatedAdminMixin
from htqweb.middleware.service_gate import PREFIX_TO_SERVICE, prefix_matches, service_name_for_app_label

# ─────────────────────────────────────────────────────────────────────────
# Shared discovery: "domain app" = anything under apps.* except apps.core,
# the shared foundation (its tasks.py deliberately hosts an UNguarded
# reference task, `ping`, alongside the guarded `guarded_ping` example — it
# has no service of its own to gate against, so it is out of scope for all
# three tests below, exactly like it's out of scope for the per-app route
# sweeps).
# ─────────────────────────────────────────────────────────────────────────


def _domain_app_configs():
    # ".tests." отсекает аппки-фикстуры, живущие ВНУТРИ тестов доменной
    # аппки и подключаемые только в htqweb.settings.test (сейчас такая одна —
    # apps.signoff.tests.testapp, минимальная согласуемая модель, на которой
    # проверяется универсальность движка signoff). Это не ослабление
    # инварианта: у тестовой модели нет ни продовой админки, которую надо
    # гейтить, ни задач Celery, ни соседей, которым нужен её interface —
    # требовать от неё доменную обвязку значит требовать мёртвый код.
    return [
        c for c in django_apps.get_app_configs()
        if c.name.startswith("apps.") and c.label != "core"
        and ".tests." not in c.name
    ]


# ═══════════════════════════════════════════════════════════════════════
# Test 1 — require_service() must be the first executable statement of
# every domain Celery task.
# ═══════════════════════════════════════════════════════════════════════


#: Related-names ``htqweb/celery.py`` autodiscovers tasks under, beyond the
#: default ``tasks``. ``tasks_export`` — bpp: печать/экспорт (A2.2, задача
#: 6), отдельный файл от ``apps/bpp/tasks.py`` (ночная сверка «Задействовано»,
#: зона B), чтобы задачи модуля не конфликтовали правками в одном файле,
#: пока обе части пишутся параллельно (см. докстринг ``tasks_export.py``).
#: ``tasks_bank`` — bpp: разбор выписки (этап 3 A, задача 3), по той же
#: причине. Список держим в паре с ``htqweb/celery.py``: новый related_name там —
#: новое имя и здесь, иначе его задачи молча выпадут из обоих сторожей ниже.
_TASK_MODULE_RELATED_NAMES = ("tasks", "tasks_export", "tasks_bank")


def _iter_domain_tasks():
    """Yield (app_label, service, task) for every ``@shared_task`` DEFINED
    (not merely imported) in ``apps/<domain>/tasks.py`` or one of
    ``_TASK_MODULE_RELATED_NAMES``'s other modules, for every domain app
    that has one at all.

    ``importlib.util.find_spec`` (not a bare try/import/except ImportError)
    tells apart "this app has no such module" (skip — legitimately nothing
    to check, e.g. apps.companies today) from "module exists but blows up on
    import" (let it raise — that is a real bug, not something to swallow
    into a silent skip).
    """
    for config in _domain_app_configs():
        service = service_name_for_app_label(config.label)
        for related_name in _TASK_MODULE_RELATED_NAMES:
            tasks_module_name = f"{config.name}.{related_name}"
            if importlib.util.find_spec(tasks_module_name) is None:
                continue
            tasks_module = importlib.import_module(tasks_module_name)
            for _name, obj in inspect.getmembers(tasks_module):
                if isinstance(obj, CeleryTask) and obj.__module__ == tasks_module_name:
                    yield config.label, service, obj


def _first_executable_stmt(func) -> ast.stmt | None:
    """The AST node of ``func``'s first body statement after its docstring
    (``None`` if the body is empty past the docstring)."""
    source = textwrap.dedent(inspect.getsource(func))
    tree = ast.parse(source)
    func_def = tree.body[0]
    assert isinstance(func_def, (ast.FunctionDef, ast.AsyncFunctionDef))
    body = func_def.body
    if (
        body
        and isinstance(body[0], ast.Expr)
        and isinstance(body[0].value, ast.Constant)
        and isinstance(body[0].value.value, str)
    ):
        body = body[1:]
    return body[0] if body else None


def _is_require_service_call(stmt: ast.stmt | None, service: str) -> bool:
    return (
        stmt is not None
        and isinstance(stmt, ast.Expr)
        and isinstance(stmt.value, ast.Call)
        and isinstance(stmt.value.func, ast.Name)
        and stmt.value.func.id == "require_service"
        and len(stmt.value.args) == 1
        and isinstance(stmt.value.args[0], ast.Constant)
        and stmt.value.args[0].value == service
    )


def test_every_domain_task_guards_disableability_first():
    violations = []
    tasks_seen = 0
    for app_label, service, task in _iter_domain_tasks():
        tasks_seen += 1
        fn = getattr(task, "run", None) or inspect.unwrap(task)
        stmt = _first_executable_stmt(fn)
        if not _is_require_service_call(stmt, service):
            got = ast.unparse(stmt) if stmt is not None else "<empty body>"
            violations.append(
                f"{app_label}.tasks.{task.name.rsplit('.', 1)[-1]}: "
                f"first statement must be require_service({service!r}), got: {got}"
            )
    # A tautology-proof empty pass would be worse than no test at all —
    # make sure discovery actually found something before trusting an
    # empty violations list.
    assert tasks_seen > 0, "discovered zero domain Celery tasks — the sweep itself is broken"
    assert violations == [], (
        "Celery tasks missing the require_service() disableability guard as "
        "their first statement:\n  " + "\n  ".join(violations)
    )


# ═══════════════════════════════════════════════════════════════════════
# Test 1b — every TENANT_APPS task must be @company_task or an explicitly
# marked dispatcher (docs/multi-company-tenancy-followups.md п.1).
# ═══════════════════════════════════════════════════════════════════════
#
# A TENANT_APPS app's tables live in a company's own Postgres schema
# (htqweb/tenancy/context.py::schema_for), not public — a Celery task has no
# HTTP request to inherit a company from, so a task that touches its own
# app's models MUST be @company_task (htqweb/tenancy/celery.py), which turns
# a missing ``company_slug`` into ``MissingCompanyArgument`` instead of a
# silent, wrong read of ``public``. The one sanctioned exception is a
# dispatcher: it does not touch its app's models at all, only reads the
# (non-tenant) company registry and fans a *_task per company — those are
# exempt, but only if marked as such, explicitly, via
# ``@company_dispatch_task``. Telling the two apart by function name (e.g. a
# ``_dispatch`` suffix convention) was rejected: a naming convention drifts
# from the code silently, an attribute set by a decorator cannot — the
# decorator IS the thing being required, so misusing it is a contradiction
# the sweep catches, not a convention the sweep has to trust.
#
# Why this is `is_company_task`/`is_company_dispatch_task` attributes and
# not e.g. an AST check for "does the function call company_task": both
# decorators set the marker on exactly the object ``task.run`` already is
# (see their docstrings in htqweb/tenancy/celery.py), so the check is a
# plain attribute read — no unwrap, no source parsing, nothing that could
# be fooled by an unrelated `functools.wraps`-based decorator.


def _company_marker(fn) -> str | None:
    """``"company_task"``, ``"dispatch"``, or ``None`` — whichever of the two
    tenancy markers ``fn`` (typically a Celery task's ``.run``) carries."""
    if getattr(fn, "is_company_task", False):
        return "company_task"
    if getattr(fn, "is_company_dispatch_task", False):
        return "dispatch"
    return None


def test_company_marker_helper_flags_missing_and_conflicting_markers():
    """Unit-level guard for the helper the sweep below relies on — proves the
    predicate itself distinguishes the three cases before trusting it over
    real task modules."""
    def unmarked():
        pass

    def real_task():
        pass
    real_task.is_company_task = True

    def dispatcher():
        pass
    dispatcher.is_company_dispatch_task = True

    assert _company_marker(unmarked) is None
    assert _company_marker(real_task) == "company_task"
    assert _company_marker(dispatcher) == "dispatch"


def test_tenant_app_tasks_use_company_task_or_are_marked_dispatchers():
    tenant_apps = frozenset(django_settings.TENANT_APPS)
    violations = []
    tasks_seen = 0
    for app_label, _service, task in _iter_domain_tasks():
        if app_label not in tenant_apps:
            continue
        tasks_seen += 1
        fn = getattr(task, "run", None) or inspect.unwrap(task)
        if _company_marker(fn) is None:
            violations.append(
                f"{app_label}.tasks.{task.name.rsplit('.', 1)[-1]}: tenant-app "
                "(settings.TENANT_APPS) task must be @company_task "
                "(htqweb.tenancy.celery) or explicitly marked a dispatcher via "
                "@company_dispatch_task — a task with no HTTP request has no "
                "company context unless one of these gives it one"
            )
    # Same tautology guard as Test 1: TENANT_APPS is non-empty and every
    # member currently has a tasks.py, so an empty sweep means discovery
    # broke, not that there was nothing to check.
    assert tasks_seen > 0, (
        "discovered zero tenant-app Celery tasks — the sweep itself is broken"
    )
    assert violations == [], (
        "Tenant-app Celery tasks without @company_task and without an "
        "explicit dispatcher marker:\n  " + "\n  ".join(violations)
    )


def test_company_tasks_accept_company_slug_by_signature():
    """Celery checks ``.delay()``/``.apply_async()`` arguments against the
    task's signature before queueing. On Python 3.14 it reads it with
    ``inspect.signature``, which follows ``__wrapped__`` (set by ``@wraps``)
    down to the undecorated function — without ``company_slug`` — so every
    ``.delay(company_slug=…)`` died with ``TypeError`` in prod and CI while
    passing on a 3.13 dev venv. ``inspect.signature`` follows ``__wrapped__``
    on every Python, so this check catches the regression on any of them."""
    tenant_apps = frozenset(django_settings.TENANT_APPS)
    violations = []
    tasks_seen = 0
    for app_label, _service, task in _iter_domain_tasks():
        fn = getattr(task, "run", None) or inspect.unwrap(task)
        if app_label not in tenant_apps or _company_marker(fn) != "company_task":
            continue
        tasks_seen += 1
        try:
            inspect.signature(fn).bind_partial(company_slug="probe")
        except TypeError as exc:
            violations.append(f"{task.name}: {exc}")
    assert tasks_seen > 0, "discovered zero @company_task tasks — the sweep itself is broken"
    assert violations == [], (
        "@company_task tasks whose signature rejects company_slug (Celery would "
        "refuse .delay(company_slug=…)):\n  " + "\n  ".join(violations)
    )


# ═══════════════════════════════════════════════════════════════════════
# Test 2 — every domain ModelAdmin must mix in ServiceGatedAdminMixin.
# ═══════════════════════════════════════════════════════════════════════

# Empty as of R2: apps/media_files/admin.py now registers all 3 models
# (FileMetadata, FileVariant, AuditLog) with ServiceGatedAdminMixin, closing
# the last documented gap. Kept as a named set (not deleted outright) so a
# future gap has an established, TODO-annotated place to land rather than
# reintroducing the pattern from scratch.
_KNOWN_UNREGISTERED: set[str] = set()

# ServiceStatus is the operator on/off switch itself. Wrapping it in the
# gate it implements would be a lockout footgun: if `core` (or any label,
# via a fat-fingered row) were ever disabled, the ONLY admin screen able to
# flip it back would refuse to load. See apps/core/admin.py's module
# docstring — this is the ONE sanctioned exception, by identity, not by
# app_label (so a future apps.core model, should one ever appear, is not
# accidentally exempted too).
_ANTI_LOCKOUT_EXEMPT = {ServiceStatus}


def test_every_domain_model_admin_has_service_gate_mixin():
    violations = []
    labels_with_registered_admin: set[str] = set()

    for model, model_admin in admin.site._registry.items():
        # Third-party/stock apps (django.contrib.auth's Group,
        # django_celery_results, django_celery_beat, django_json_widget's
        # own demo model if any, ...) are never expected to carry our
        # platform-specific mixin — filter by module path, not by an
        # explicit deny-list, so a new third-party admin never needs an
        # edit here.
        if not model.__module__.startswith("apps."):
            continue
        if model in _ANTI_LOCKOUT_EXEMPT:
            continue

        labels_with_registered_admin.add(model._meta.app_label)
        if not isinstance(model_admin, ServiceGatedAdminMixin):
            violations.append(
                f"{model.__module__}.{model.__name__} is registered with "
                f"{type(model_admin).__name__}, missing ServiceGatedAdminMixin"
            )

    assert violations == [], (
        "Domain ModelAdmins missing ServiceGatedAdminMixin:\n  "
        + "\n  ".join(violations)
    )

    # Требуем зарегистрированную gated-админку только от аппок, у которых УЖЕ
    # есть ≥1 конкретная модель. Свежескаффолженная доменная аппка с пустым
    # models.py (prep 4.0, PLAN.md §5) регистрировать пока нечего — она здесь
    # пропускается; в день, когда добавит первую модель, снова попадёт под
    # проверку и обязана дать ModelAdmin под ServiceGatedAdminMixin (или
    # TODO-запись в _KNOWN_UNREGISTERED). Так добавление доменных аппок в prep
    # не заставляет фазы править этот общий мета-тест (точка конфликта потоков).
    domain_labels = {
        c.label for c in _domain_app_configs() if list(c.get_models())
    }
    missing_entirely = domain_labels - labels_with_registered_admin - _KNOWN_UNREGISTERED
    assert missing_entirely == set(), (
        "Domain app(s) with ZERO registered ModelAdmin and not in the "
        f"documented _KNOWN_UNREGISTERED allow-list: {sorted(missing_entirely)} "
        "— either register their models under ServiceGatedAdminMixin, or add "
        "a TODO-annotated allow-list entry if this is a known, tracked gap."
    )


# ═══════════════════════════════════════════════════════════════════════
# Test 3 — disableability sweep generated from the URL resolver, not a
# hand-maintained list.
# ═══════════════════════════════════════════════════════════════════════
#
# Method choice: every request below is a GET regardless of what methods
# the target view actually accepts. That is deliberate, not an oversight —
# ServiceGateMiddleware (htqweb/middleware/service_gate.py) is the SECOND
# middleware in MIDDLEWARE (htqweb/settings/base.py), running well before
# Django resolves the path to a view at all, and it matches purely on
# `request.path.startswith(prefix)` — the HTTP method never enters into it.
# A disabled service's routes 503 for literally any method, including ones
# the view would itself reject with 405 if the gate let it through. GET is
# therefore both safe and sufficient for every entry; this comment is the
# record of *why*, so nobody "fixes" this into a per-route method map later
# under the mistaken belief it was an oversight.

_CONVERTER_VALUES = {
    "uuid": lambda: str(uuid_module.uuid4()),
    "int": lambda: "1",
    "str": lambda: "x",
    "path": lambda: "x/y",
}
_CONVERTER_RE = re.compile(r"<(\w+):(\w+)>")

# (service, raw_route_with_placeholders) pairs genuinely hard to synthesize
# a URL for, with a reason each. Empty today — every path converter
# actually used across apps/*/urls.py (int, str, uuid, path) has a value in
# _CONVERTER_VALUES above. Kept as a documented seam for the future rather
# than deleted, per the task brief.
_SWEEP_SKIP: set[tuple[str, str]] = set()


def _concretize(route: str) -> str:
    """Substitute a valid dummy value for every ``<converter:name>`` in a
    Django route string. Raises (loudly, not silently) for a converter type
    with no entry in _CONVERTER_VALUES — better a clear KeyError pointing
    here than a route quietly dropped from coverage."""
    def repl(match: re.Match) -> str:
        converter, _name = match.group(1), match.group(2)
        return _CONVERTER_VALUES[converter]()
    return _CONVERTER_RE.sub(repl, route)


def _leaf_routes():
    """Every concrete ``(full_route, view_callback)`` leaf in the root
    URLconf, recursively resolving every ``include()``. ``full_route`` has
    no leading slash (Django route strings, e.g. ``"api/cms/v1/"``, never
    carry one — added by callers that need it)."""
    def walk(resolver, prefix: str):
        for entry in resolver.url_patterns:
            full = prefix + str(entry.pattern)
            if isinstance(entry, URLResolver):
                yield from walk(entry, full)
            else:
                yield full, entry.callback
    yield from walk(get_resolver(), "")


def _sweep_targets() -> list[tuple[str, str]]:
    """(service, concrete_path) for every URL the live resolver has
    registered under a mounted, HTTP-routed PREFIX_TO_SERVICE prefix.

    A prefix with zero matches (an app not mounted yet, e.g. hr/tasks/
    approvals/mail — see htqweb/urls.py, which only includes cms/users/
    media today) simply contributes no targets; it is not an error, since
    "actually mounted" is exactly the filter the task asks for. `/ws/...`
    prefixes are skipped outright: they're WebSocket routing (not-yet-built
    per PREFIX_TO_SERVICE's own comment), never registered in Django's
    URLconf, so the resolver walk would never find them anyway — the
    explicit skip just documents that this is expected, not a discovery bug.
    """
    all_leaves = [("/" + full, callback) for full, callback in _leaf_routes()]
    targets: list[tuple[str, str]] = []
    for prefix, service in PREFIX_TO_SERVICE.items():
        if prefix.startswith("/ws/"):
            continue
        for full, _callback in all_leaves:
            if not prefix_matches(full, prefix):
                continue
            if (service, full) in _SWEEP_SKIP:
                continue
            targets.append((service, _concretize(full)))
    return targets


_SWEEP_TARGETS = _sweep_targets()
_SWEEP_IDS = [f"{service} {path}" for service, path in _SWEEP_TARGETS]


@pytest.mark.django_db
@pytest.mark.parametrize("service,path", _SWEEP_TARGETS, ids=_SWEEP_IDS)
def test_resolver_discovered_route_503s_when_its_service_is_disabled(service, path):
    ServiceStatus.objects.update_or_create(app_label=service, defaults={"enabled": False})
    # The autouse fixture in conftest.py only clears the cache BETWEEN
    # tests; within THIS test the 5s TTL (apps/core/services.py) could
    # still serve a stale "enabled" read straight after the write above —
    # bust the specific key immediately, same as
    # apps.core.admin.ServiceStatusAdmin.save_model does.
    cache.delete(f"svc-status:{service}")

    resp = Client().get(path)

    assert resp.status_code == 503, (
        f"{path} did not 503 with {service!r} disabled (got {resp.status_code}) "
        "— a route exists under a gated prefix that the resolver sweep found "
        "but the gate did not catch"
    )
    body = resp.json()
    assert set(body) == {"detail", "code", "service"}
    assert body["code"] == "service_disabled"
    assert body["service"] == service
    assert body["detail"]


def test_resolver_sweep_covers_users_cms_and_media():
    """Canary for the discovery mechanism itself: if this ever collects
    zero routes for one of the three currently-mounted domains, the sweep
    above would vacuously pass with nothing tested — this catches that."""
    covered = {service for service, _path in _SWEEP_TARGETS}
    for must_cover in ("users", "cms", "media"):
        assert must_cover in covered, (
            f"resolver sweep found no routes for service {must_cover!r} — "
            "discovery is broken (or the app is no longer mounted in htqweb/urls.py)"
        )


# ═══════════════════════════════════════════════════════════════════════
# Test 4 — every schema with a pair of dates must validate their order.
# ═══════════════════════════════════════════════════════════════════════
#
# Правило скучное («конец не раньше начала»), интересна история: в БД оно
# стоит пятью CheckConstraint, в схемах ``*Create`` — валидатором с пометкой
# «здесь это 422 с текстом, а не IntegrityError→500», а на ``*Update`` его
# просто забыли. Правка блока с перепутанными датами уходила в базу и
# возвращалась 409 «Блок с таким названием уже есть» — вьюха ловит
# IntegrityError и знает про него одно объяснение.
#
# Забыть примесь на НОВОЙ схеме так же легко, поэтому проверка обходит схемы
# всех аппок рефлексией: пара дат из ``DATE_PAIRS`` есть — ``OrderedDates``
# обязана быть в предках.

def _inbound_schema_names(views_source: str) -> set[str]:
    """Имена схем, стоящих в ``body=`` — то есть разбирающих ТЕЛО ЗАПРОСА.

    Только они и должны проверять ввод. Схемы ответа (``*Response``) с той же
    парой дат трогать нельзя: они отдают то, что уже лежит в базе, и валидатор
    на них уронил бы чтение старых строк, а не поймал бы ошибку ввода.

    Ищем по ``body=schemas.X`` в аргументах любого вызова, а не по имени
    класса: имя — плохой признак. ``PMOMemberAdd`` разбирает тело, хотя не
    кончается ни на Create, ни на Update.
    """
    names: set[str] = set()
    for node in ast.walk(ast.parse(views_source)):
        if not isinstance(node, ast.Call):
            continue
        for kw in node.keywords:
            if kw.arg != "body":
                continue
            if isinstance(kw.value, ast.Attribute):
                names.add(kw.value.attr)
    return names


def _iter_inbound_schemas():
    """Схемы всех доменных аппок, читающие тело запроса: (app_label, класс)."""
    for config in django_apps.get_app_configs():
        if not config.name.startswith("apps."):
            continue
        module_name = f"{config.name}.schemas"
        if importlib.util.find_spec(module_name) is None:
            continue
        views_spec = importlib.util.find_spec(f"{config.name}.views")
        if views_spec is None or views_spec.origin is None:
            continue
        wanted = _inbound_schema_names(
            pathlib.Path(views_spec.origin).read_text(encoding="utf-8"))
        module = importlib.import_module(module_name)
        for name, obj in vars(module).items():
            if (name in wanted and inspect.isclass(obj)
                    and issubclass(obj, PydanticBaseModel)
                    and obj.__module__ == module_name):
                yield config.label, obj


def test_every_inbound_schema_with_a_date_pair_validates_their_order():
    violations = []
    schemas_seen = 0
    with_dates = 0
    for app_label, model in _iter_inbound_schemas():
        schemas_seen += 1
        fields = set(model.model_fields)
        pairs = [(start, end) for start, end, _ in DATE_PAIRS
                 if start in fields and end in fields]
        if not pairs:
            continue
        with_dates += 1
        if not issubclass(model, OrderedDates):
            named = ", ".join(f"{start}/{end}" for start, end in pairs)
            violations.append(
                f"{app_label}.schemas.{model.__name__} ({named}): "
                "унаследуйте htqweb.date_rules.OrderedDates"
            )

    # Пустой проход хуже отсутствия теста: он выглядит зелёным, ничего не
    # проверив. Убеждаемся, что обход вообще что-то нашёл.
    assert schemas_seen > 0, "не найдено ни одной входящей схемы — сломан сам обход"
    assert with_dates > 0, (
        "ни одна схема не имеет пары дат — либо DATE_PAIRS разошлась с кодом, "
        "либо обход смотрит не туда"
    )
    assert violations == [], (
        "схемы с парой дат без проверки порядка:\n  " + "\n  ".join(violations)
    )


def test_date_pairs_table_matches_the_database_constraints():
    """Таблица пар не должна отставать от ограничений в БД.

    ``ck_*_dates`` в моделях — источник истины о том, какие пары вообще
    существуют. Появится шестое ограничение с новой парой имён — правило о
    ней узнает только отсюда.
    """
    known = {(start, end) for start, end, _ in DATE_PAIRS}
    missing = []
    for model in django_apps.get_models():
        for constraint in model._meta.constraints:
            name = getattr(constraint, "name", "")
            if not name.startswith("ck_") or not name.endswith("dates"):
                continue
            fields = {f.name for f in model._meta.get_fields()
                      if hasattr(f, "attname")}
            if not any(start in fields and end in fields for start, end in known):
                missing.append(f"{model._meta.label}: {name}")
    assert missing == [], (
        "ограничение на даты есть, а пары полей нет в DATE_PAIRS "
        "(htqweb/date_rules.py):\n  " + "\n  ".join(missing)
    )
