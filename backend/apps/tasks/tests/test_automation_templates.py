"""Шаблоны автоматизации по ссылке (волна 4, п.12, R4.3).

Спека ``docs/plans/2026-12-01-review-fixes-wave4-spec.md`` §2.3, AC-1…AC-43.
Доски — отдел ``it`` (доска A, глава HEAD_IT) и отдел ``ops`` (доска B, глава
HEAD_OPS) одной компании; поля, варианты, шаблоны чек-листов и метки — на
доске A.

Новый код (``templates``, ``AutomationTemplate``, ``REF_PLACES``,
``strip_foreign``, ``parse_steps``) импортируется ТОЛЬКО внутри тестов и
фикстур: слепок ``_collect`` (AC-26) должен собираться и проходить и на
коде до правки.
"""

from __future__ import annotations

import copy
import hashlib
import json
import re
import threading

import pytest
from django.db import connection
from django.test import Client
from django.test.utils import CaptureQueriesContext

from apps.tasks.services.automation import catalog

from .helpers import BASE, COMPANY, admin_token, auth, token
from .org_fixtures import EMP_IT, HEAD_IT, HEAD_OPS, OUTSIDER, as_user

# ── AC-26: слепок ``_collect`` до и после перевода на REF_PLACES ─────────

#: Символические ссылки слепка → фиксированные номера (слепок не ходит в БД).
FIXED = {"L1": 101, "L2": 102, "U1": 201, "U2": 202, "U3": 203, "GONE": 9_000_001,
         "F1": 301, "F2": 302, "F3": 303, "FX": 304, "TA": "tA"}

#: Набор на каждую строку REF_PLACES вида label|user|field|template, в
#: состояниях «when истинно» и «when ложно».
SNAPSHOT_CASES = {
    "labels": ("rule", {"type": "label_added", "label_id": "L1"},
               [{"type": "has_label", "label_id": "L2"}],
               [{"type": "add_label", "label_id": "L1"}, {"type": "remove_label", "label_id": "L2"}]),
    "label_any": ("rule", {"type": "label_removed", "label_id": None}, [],
                  [{"type": "add_assignee", "user_id": "U1"}]),
    "people": ("rule", {"type": "assignee_added", "user_id": "U2"},
               [{"type": "assigned", "who": "user", "user_id": "U1"},
                {"type": "actor", "op": "is", "user_id": "U3"}],
               [{"type": "remove_assignee", "user_id": "U2"},
                {"type": "set_supervisor", "who": "user", "user_id": "U3"}]),
    "people_hidden": ("rule", {"type": "assignee_removed", "user_id": None},
                      [{"type": "assigned", "who": "anyone", "user_id": "U1"},
                       {"type": "actor", "op": "automation", "user_id": "U2"}],
                      [{"type": "set_supervisor", "who": "actor", "user_id": "U3"}]),
    "fields": ("rule", {"type": "field_changed", "field_id": "F1", "op": "equals", "value": "o1"},
               [{"type": "field", "field_id": "F2", "op": "gt", "value": 3}],
               [{"type": "set_field", "field_id": "F1", "value": "o2"},
                {"type": "clear_field", "field_id": "F2"},
                {"type": "increment_field", "field_id": "F2", "by": 1},
                {"type": "shift_field_date", "field_id": "F3", "days": 2},
                {"type": "set_due", "mode": "field", "field_id": "F3"},
                {"type": "add_checklist", "title": "Проверка", "template_id": "TA"}]),
    "hidden_field_and_template": (
        "rule", {"type": "moved"}, [],
        [{"type": "set_due", "mode": "in_days", "days": 2, "field_id": "FX"},
         {"type": "add_checklist", "title": "Пустой", "template_id": ""},
         {"type": "random_assignee", "user_ids": ["U1", "U2"]},
         {"type": "round_robin_assignee", "user_ids": ["U3"]},
         {"type": "notify", "user_ids": ["U1"], "text": "Привет"},
         {"type": "create_task", "summary": "Новая", "label_ids": ["L1"],
          "assignee_ids": ["U2"], "template_id": "TA"},
         {"type": "create_subtask", "summary": "Под", "template_id": "TA"}]),
    "sort_by_field": ("board_button", {"type": "board_button", "cards": None}, [],
                      [{"type": "sort_column", "status": "todo", "by": "field", "field_id": "F2"},
                       {"type": "create_task", "summary": "Без шаблона", "template_id": ""}]),
    "sort_by_due": ("board_button", {"type": "board_button", "cards": None}, [],
                    [{"type": "sort_column", "status": "todo", "by": "due", "field_id": "F2"}]),
    "gone_hidden": ("rule", {"type": "moved"},
                    [{"type": "assigned", "who": "anyone", "user_id": "GONE"}],
                    [{"type": "complete"}]),
}

#: Снят на ``catalog.py`` ДО перевода ``_collect`` на ``REF_PLACES``.
SNAPSHOT_EXPECTED = {
    "labels": {"labels": [101, 102], "users": [], "templates": [], "fields": {}},
    "label_any": {"labels": [], "users": [201], "templates": [], "fields": {}},
    "people": {"labels": [], "users": [201, 202, 203], "templates": [], "fields": {}},
    "people_hidden": {"labels": [], "users": [201, 202, 203], "templates": [], "fields": {}},
    "fields": {
        "labels": [], "users": [], "templates": ["tA"],
        "fields": {
            301: [("trigger", {"type": "field_changed", "field_id": 301, "op": "equals",
                               "value": "o1"}),
                  ("set", {"type": "set_field", "field_id": 301, "mode": "value", "value": "o2",
                           "days": 0, "working": False})],
            302: [("condition", {"type": "field", "field_id": 302, "op": "gt", "value": 3}),
                  ("clear", {"type": "clear_field", "field_id": 302}),
                  ("increment", {"type": "increment_field", "field_id": 302, "by": 1.0})],
            303: [("shift_date", {"type": "shift_field_date", "field_id": 303, "days": 2,
                                  "working": False}),
                  ("due_from", {"type": "set_due", "mode": "field", "days": 0, "working": False,
                                "field_id": 303})],
        },
    },
    "hidden_field_and_template": {"labels": [101], "users": [201, 202, 203],
                                  "templates": ["tA"], "fields": {}},
    "sort_by_field": {
        "labels": [], "users": [], "templates": [],
        "fields": {302: [("sort", {"type": "sort_column", "status": "todo", "by": "field",
                                   "field_id": 302, "direction": "asc"})]},
    },
    "sort_by_due": {"labels": [], "users": [], "templates": [], "fields": {}},
    "gone_hidden": {"labels": [], "users": [9000001], "templates": [], "fields": {}},
}

#: Итог ``catalog.validate`` на доске A с живыми ссылками (снят до правки):
#: «ok» или (code, detail, details).
VALIDATE_EXPECTED = {
    "labels": "ok", "label_any": "ok", "people": "ok", "people_hidden": "ok", "fields": "ok",
    "hidden_field_and_template": "ok", "sort_by_field": "ok", "sort_by_due": "ok",
    "gone_hidden": ("automation_invalid", "Человек не работает в компании",
                    {"user_ids": [9000001]}),
}


def _subst(value, mapping):
    """Символические ссылки (строки ``L1``, ``U2``…) → значения ``mapping``."""
    if isinstance(value, dict):
        return {k: _subst(v, mapping) for k, v in value.items()}
    if isinstance(value, list):
        return [_subst(v, mapping) for v in value]
    if isinstance(value, tuple):
        return tuple(_subst(v, mapping) for v in value)
    if isinstance(value, str) and value in mapping:
        return mapping[value]
    return value


def _snapshot(catalog_module, kind, trigger, conditions, actions) -> dict:
    trigger_spec = catalog_module.TRIGGERS_BY_KIND[kind].validate_python(trigger)
    condition_specs = catalog_module._CONDITIONS.validate_python(conditions)
    action_specs = catalog_module._ACTIONS.validate_python(actions)
    refs = catalog_module._Refs(None)
    catalog_module._collect(refs, trigger_spec, condition_specs, action_specs)
    return {
        "labels": sorted(refs.labels),
        "users": sorted(refs.users),
        "templates": sorted(refs.templates),
        "fields": {fid: [(use, spec.model_dump(mode="json")) for use, spec in uses]
                   for fid, uses in refs.fields.items()},
    }


def test_collect_unchanged_snapshot_pure():
    for name, (kind, trigger, conditions, actions) in SNAPSHOT_CASES.items():
        t, c, a = _subst((trigger, conditions, actions), FIXED)
        assert _snapshot(catalog, kind, t, c, a) == SNAPSHOT_EXPECTED[name], name


# ── общие фикстуры ──────────────────────────────────────────────────────

pytestmark = pytest.mark.django_db

U1, U2, U3 = 7401, 7402, 7403
GONE = 9_000_001


@pytest.fixture
def world():
    from apps.tasks.models import BoardField, BoardSettings

    from .automation_helpers import dept_board, label, members
    from .org_fixtures import EMP_IT, HEAD_IT, HEAD_OPS, OUTSIDER, make_org

    org = make_org()
    members(HEAD_IT, HEAD_OPS, EMP_IT, OUTSIDER, U1, U2, U3)
    f1 = BoardField.objects.create(board_kind="department", board_id=org.it.id, name="Этап",
                                   field_type="list", position="V",
                                   options=[{"id": "o1", "name": "Стройка", "color": None},
                                            {"id": "o2", "name": "Сдача", "color": None}])
    f2 = BoardField.objects.create(board_kind="department", board_id=org.it.id, name="Объём",
                                   field_type="number", position="W")
    f3 = BoardField.objects.create(board_kind="department", board_id=org.it.id, name="Когда",
                                   field_type="date", position="X")
    fx = BoardField.objects.create(board_kind="department", board_id=org.ops.id, name="Чужое",
                                   field_type="date", position="V")
    BoardSettings.objects.create(board_kind="department", board_id=org.it.id,
                                 checklist_templates=[{"id": "tA", "title": "Приёмка",
                                                       "items": ["Раз", "Два"]}])
    l1, l2 = label("Срочно"), label("Брак")
    mapping = {"L1": l1.pk, "L2": l2.pk, "U1": U1, "U2": U2, "U3": U3, "GONE": GONE,
               "F1": f1.pk, "F2": f2.pk, "F3": f3.pk, "FX": fx.pk, "TA": "tA"}
    return {"org": org, "a": dept_board(org.it), "b": dept_board(org.ops), "map": mapping,
            "f1": f1, "f2": f2, "f3": f3, "fx": fx, "l1": l1, "l2": l2}


def _with_company(fn):
    from htqweb.tenancy.context import reset_company, set_company

    from .helpers import COMPANY

    token = set_company(COMPANY)
    try:
        return fn()
    finally:
        reset_company(token)


def _outcome(board, kind, trigger, conditions, actions):
    from htqweb.errors import DomainError

    try:
        _with_company(lambda: catalog.validate(board, kind, trigger, conditions, actions))
    except DomainError as exc:
        return (exc.code, exc.message, exc.details)
    return "ok"


def test_collect_unchanged_snapshot(world):
    """AC-26: слепок ``_Refs`` и итог ``validate`` на доске A — как до правки."""
    test_collect_unchanged_snapshot_pure()
    got = {}
    for name, (kind, trigger, conditions, actions) in SNAPSHOT_CASES.items():
        t, c, a = _subst((trigger, conditions, actions), world["map"])
        got[name] = _outcome(world["a"], kind, t, copy.deepcopy(c), copy.deepcopy(a))
    assert got == VALIDATE_EXPECTED


# ── помощники ручек ─────────────────────────────────────────────────────

NOBODY = 4243
G1, G2, G3 = 9_000_011, 9_000_012, 9_000_013
PATH = re.compile(r"^/tasks/automation/shared/([A-Za-z0-9_-]{43})$")


def _headers(who):
    return auth(admin_token()) if who == "admin" else as_user(who)


def _post(path, body=None, who=HEAD_IT, raw=None):
    data = raw if raw is not None else json.dumps(body or {})
    return Client().post(f"{BASE}{path}", data=data, content_type="application/json",
                         **_headers(who))


def _get(path, who=HEAD_IT):
    return Client().get(f"{BASE}{path}", **_headers(who))


def _delete(path, who=HEAD_IT):
    return Client().delete(f"{BASE}{path}", **_headers(who))


def _to_template(rule_id, who=HEAD_IT, body=None, raw=None):
    return _post(f"/boards/automation/{rule_id}/to-template", body, who=who, raw=raw)


def _share(template_id, who=HEAD_IT) -> str:
    resp = _post(f"/automation-templates/{template_id}/share", who=who)
    assert resp.status_code == 200, resp.content
    match = PATH.match(resp.json()["path"])
    assert match, resp.json()
    return match.group(1)


def _draft(template_id, board, who=HEAD_IT):
    query = "" if board is None else f"?board={board}"
    return _get(f"/automation-templates/{template_id}/draft{query}", who=who)


def _rule(world, trigger, actions, conditions=None, *, board="a", kind="rule",
          name="Правило", icon=""):
    from apps.tasks.models import AutomationRule

    from .automation_helpers import add_rule

    rule = add_rule(world[board], trigger, actions, conditions, kind=kind, name=name)
    if icon:
        AutomationRule.objects.filter(pk=rule.pk).update(icon=icon)
        rule.refresh_from_db()
    return rule


def _template(owner, kind, trigger, actions, conditions=None, *, name="Шаблон"):
    from apps.tasks.models import AutomationTemplate

    return AutomationTemplate.objects.create(
        owner_id=owner, name=name, kind=kind,
        payload={"trigger": trigger, "conditions": conditions or [], "actions": actions})


def _dept(world, key):
    return f"department:{world['org'].it.id if key == 'a' else world['org'].ops.id}"


def _counts():
    from apps.tasks.models import AutomationRule, AutomationRun, AutomationTemplate

    return (AutomationRule.objects.count(), AutomationRun.objects.count(),
            AutomationTemplate.objects.count())


def _removed(resp):
    assert resp.status_code == 200, resp.content
    return [{k: row[k] for k in ("path", "ref", "id", "required")} for row in resp.json()["removed"]]


def _own_template(world, who=HEAD_IT, **body):
    rule = _rule(world, {"type": "moved"}, [{"type": "complete"}])
    resp = _to_template(rule.pk, who=who, body=body)
    assert resp.status_code == 201, resp.content
    return resp.json()


# ── AC-1…AC-6: шаблон из правила, список, удаление ──────────────────────

def test_to_template_copies_rule_and_ref_names(world):
    rule = _rule(world, {"type": "field_changed", "field_id": world["f1"].pk, "op": "equals",
                         "value": "o1"},
                 [{"type": "add_checklist", "title": "Приёмка", "template_id": "tA"},
                  {"type": "set_field", "field_id": world["f2"].pk, "value": 5}],
                 icon="star")
    resp = _to_template(rule.pk)
    assert resp.status_code == 201, resp.content
    body = resp.json()
    assert (body["trigger"], body["conditions"], body["actions"]) == (
        rule.trigger, rule.conditions, rule.actions)
    assert body["kind"] == "rule" and body["icon"] == "star"
    assert body["source_rule_id"] == rule.pk
    assert body["name"] == "Правило"
    assert body["shared"] is False and body["shared_at"] is None
    assert body["ref_names"]["fields"][str(world["f1"].pk)] == {
        "name": "Этап", "type": "list",
        "options": [{"id": "o1", "name": "Стройка"}, {"id": "o2", "name": "Сдача"}]}
    assert body["ref_names"]["fields"][str(world["f2"].pk)] == {
        "name": "Объём", "type": "number", "options": []}
    assert body["ref_names"]["templates"] == {"tA": "Приёмка"}
    assert "share_token_hash" not in body


def test_to_template_by_viewer_and_invisible_404(world):
    rule = _rule(world, {"type": "moved"}, [{"type": "complete"}])
    resp = _to_template(rule.pk, who=EMP_IT)
    assert resp.status_code == 201, resp.content
    listed = _get("/automation-templates", who=EMP_IT).json()
    assert [row["id"] for row in listed] == [resp.json()["id"]]
    foreign = _rule(world, {"type": "moved"}, [{"type": "complete"}], board="b")
    hidden = _to_template(foreign.pk, who=EMP_IT)
    missing = _to_template(999_999, who=EMP_IT)
    assert hidden.status_code == missing.status_code == 404
    assert hidden.content == missing.content
    assert hidden.json() == {"detail": "Automation not found"}


def test_to_template_name_rules(world):
    from apps.tasks.models import AutomationRule

    rule = _rule(world, {"type": "moved"}, [{"type": "complete"}], name="Имя правила")
    assert _to_template(rule.pk, body={"name": "  Моё  "}).json()["name"] == "Моё"
    assert _to_template(rule.pk, body={}).json()["name"] == "Имя правила"
    assert _to_template(rule.pk, body={"name": ""}).json()["name"] == "Имя правила"
    assert _to_template(rule.pk, body={"name": "x", "extra": 1}).status_code == 422
    assert _to_template(rule.pk, body={"name": "я" * 201}).status_code == 422
    AutomationRule.objects.filter(pk=rule.pk).update(name="")
    assert _to_template(rule.pk, body={}).status_code == 422


def test_template_survives_rule_delete(world):
    from apps.tasks.models import AutomationTemplate

    rule = _rule(world, {"type": "moved"}, [{"type": "complete"}])
    created = _to_template(rule.pk).json()
    assert _delete(f"/boards/automation/{rule.pk}").status_code == 204
    assert AutomationTemplate.objects.get(pk=created["id"]).source_rule_id == rule.pk
    assert _get("/automation-templates").json()[0]["source_rule_id"] == rule.pk


def test_list_own_newest_first(world):
    rule = _rule(world, {"type": "moved"}, [{"type": "complete"}])
    first = _to_template(rule.pk, body={"name": "Первый"}).json()
    second = _to_template(rule.pk, body={"name": "Второй"}).json()
    rows = _get("/automation-templates").json()
    assert [row["id"] for row in rows] == [second["id"], first["id"]]
    assert _get("/automation-templates", who=EMP_IT).json() == []


def test_delete_own_and_foreign(world):
    from apps.tasks.models import AutomationTemplate

    rule = _rule(world, {"type": "moved"}, [{"type": "complete"}])
    mine = _to_template(rule.pk).json()
    other = _to_template(rule.pk, who=EMP_IT).json()
    assert _delete(f"/automation-templates/{other['id']}").status_code == 404
    assert AutomationTemplate.objects.filter(pk=other["id"]).exists()
    assert _delete(f"/automation-templates/{mine['id']}").status_code == 204
    assert not AutomationTemplate.objects.filter(pk=mine["id"]).exists()
    assert _delete(f"/automation-templates/{mine['id']}").status_code == 404


# ── AC-7…AC-13: ссылка ──────────────────────────────────────────────────

def test_share_stores_only_hash(world):
    from apps.tasks.models import AutomationTemplate

    template = _own_template(world)
    tok = _share(template["id"])
    row = AutomationTemplate.objects.get(pk=template["id"])
    assert row.share_token_hash == hashlib.sha256(tok.encode()).hexdigest()
    assert row.shared_at is not None
    values = AutomationTemplate.objects.filter(pk=row.pk).values().get()
    assert all(tok not in json.dumps(value, default=str) for value in values.values())
    listed = _get("/automation-templates").json()[0]
    assert listed["shared"] is True and listed["shared_at"]


def test_shared_open_by_member(world):
    from apps.tasks.services import hydration

    template = _own_template(world)
    tok = _share(template["id"])
    resp = _get(f"/automation-templates/shared/{tok}", who=EMP_IT)
    assert resp.status_code == 200, resp.content
    body = resp.json()
    assert body["is_own"] is False
    assert body["owner_name"] == hydration.user_name(hydration.user_briefs([HEAD_IT]), HEAD_IT)
    assert set(body) == {"name", "kind", "icon", "trigger", "conditions", "actions",
                         "ref_names", "owner_name", "is_own"}
    assert _get(f"/automation-templates/shared/{tok}").json()["is_own"] is True


def test_share_again_revokes_old(world):
    template = _own_template(world)
    old = _share(template["id"])
    new = _share(template["id"])
    assert old != new
    assert _get(f"/automation-templates/shared/{new}", who=EMP_IT).status_code == 200
    assert _get(f"/automation-templates/shared/{old}", who=EMP_IT).status_code == 404


def test_unshare_idempotent(world):
    template = _own_template(world)
    tok = _share(template["id"])
    assert _delete(f"/automation-templates/{template['id']}/share").status_code == 204
    assert _get(f"/automation-templates/shared/{tok}", who=EMP_IT).status_code == 404
    assert _delete(f"/automation-templates/{template['id']}/share").status_code == 204
    assert _get("/automation-templates").json()[0]["shared"] is False
    assert _post(f"/automation-templates/{template['id']}/share", who=EMP_IT).status_code == 404
    assert _delete(f"/automation-templates/{template['id']}/share", who=EMP_IT).status_code == 404


def test_unknown_revoked_reissued_same_404(world):
    template = _own_template(world)
    revoked = _share(template["id"])
    _delete(f"/automation-templates/{template['id']}/share")
    reissued_old = _share(template["id"])
    _share(template["id"])
    answers = {(r.status_code, r.content) for r in (
        _get(f"/automation-templates/shared/{'x' * 43}", who=EMP_IT),
        _get(f"/automation-templates/shared/{revoked}", who=EMP_IT),
        _get(f"/automation-templates/shared/{reissued_old}", who=EMP_IT),
        _post(f"/automation-templates/shared/{revoked}/copy", who=EMP_IT),
    )}
    assert len(answers) == 1 and next(iter(answers))[0] == 404
    assert Client().get(f"{BASE}/automation-templates/shared/{revoked}",
                        HTTP_X_HTQ_COMPANY=COMPANY).status_code == 401


def test_shared_other_company_404(two_company_schemas):
    import importlib

    from apps.access.tests.helpers import assign
    from htqweb.tenancy.db import use_company

    templates = importlib.import_module("apps.tasks.services.automation.templates")
    x, y = two_company_schemas
    uid = 7501
    assign(x, uid, "tasks", "full")
    assign(y, uid, "tasks", "full")
    with use_company(x):
        created = templates.create_template(
            uid, name="Чужой", kind="rule",
            payload={"trigger": {"type": "moved"}, "conditions": [],
                     "actions": [{"type": "complete"}]})
        secret = templates.share(uid, created.pk)["path"].rsplit("/", 1)[1]

    def call(company, value):
        jwt = token(user_id=uid, sub=str(uid), company=company)
        return Client().get(f"{BASE}/automation-templates/shared/{value}",
                            HTTP_AUTHORIZATION=f"Bearer {jwt}", HTTP_X_HTQ_COMPANY=company)

    other = call(y, secret)
    assert other.status_code == 404
    assert other.content == call(y, "q" * 43).content
    assert call(x, secret).status_code == 200


def test_copy_shared_independent(world):
    from apps.tasks.models import AutomationTemplate

    rule = _rule(world, {"type": "field_changed", "field_id": world["f1"].pk, "op": "set"},
                 [{"type": "complete"}])
    original = _to_template(rule.pk).json()
    secret = _share(original["id"])
    resp = _post(f"/automation-templates/shared/{secret}/copy", who=EMP_IT)
    assert resp.status_code == 201, resp.content
    made = resp.json()
    assert made["id"] != original["id"]
    for key in ("name", "kind", "icon", "trigger", "conditions", "actions", "ref_names"):
        assert made[key] == original[key], key
    assert made["source_rule_id"] is None and made["shared"] is False
    assert AutomationTemplate.objects.get(pk=made["id"]).owner_id == EMP_IT
    AutomationTemplate.objects.filter(pk=made["id"]).update(payload={"trigger": {}})
    assert AutomationTemplate.objects.get(pk=original["id"]).payload["trigger"] == rule.trigger
    AutomationTemplate.objects.filter(pk=original["id"]).delete()
    assert AutomationTemplate.objects.filter(pk=made["id"]).exists()
    own = _own_template(world, who=EMP_IT)
    own_secret = _share(own["id"], who=EMP_IT)
    assert _post(f"/automation-templates/shared/{own_secret}/copy", who=EMP_IT).status_code == 201


# ── AC-14: лимит ────────────────────────────────────────────────────────

def _fill(owner, n):
    from apps.tasks.models import AutomationTemplate

    AutomationTemplate.objects.bulk_create([AutomationTemplate(
        owner_id=owner, name=f"Ш{i}", kind="rule",
        payload={"trigger": {"type": "moved"}, "conditions": [],
                 "actions": [{"type": "complete"}]}) for i in range(n)])


def test_limit_100(world):
    import importlib

    templates = importlib.import_module("apps.tasks.services.automation.templates")
    assert templates.TEMPLATE_LIMIT == 100
    rule = _rule(world, {"type": "moved"}, [{"type": "complete"}])
    other = _own_template(world, who=EMP_IT)
    secret = _share(other["id"], who=EMP_IT)
    _fill(HEAD_IT, 100)
    resp = _to_template(rule.pk)
    assert resp.status_code == 422 and resp.json()["code"] == "automation_template_limit"
    resp = _post(f"/automation-templates/shared/{secret}/copy")
    assert resp.status_code == 422 and resp.json()["code"] == "automation_template_limit"


@pytest.mark.django_db(transaction=True)
def test_limit_race_two_threads(world):
    from apps.tasks.models import AutomationTemplate

    rule = _rule(world, {"type": "moved"}, [{"type": "complete"}])
    _fill(HEAD_IT, 99)
    headers = as_user(HEAD_IT)
    go = threading.Event()
    results: list[int] = []

    def worker():
        try:
            if not go.wait(timeout=5):
                results.append(-1)
                return
            resp = Client().post(f"{BASE}/boards/automation/{rule.pk}/to-template", data="{}",
                                 content_type="application/json", **headers)
            results.append(resp.status_code)
        finally:
            connection.close()

    threads = [threading.Thread(target=worker) for _ in range(2)]
    for thread in threads:
        thread.start()
    go.set()
    for thread in threads:
        thread.join(timeout=60)
    assert sorted(results) == [201, 422]
    assert AutomationTemplate.objects.filter(owner_id=HEAD_IT).count() == 100


# ── AC-15…AC-24: черновик для доски ────────────────────────────────────

def test_draft_same_board_nothing_removed(world):
    rule = _rule(world, {"type": "field_changed", "field_id": world["f1"].pk, "op": "equals",
                         "value": "o1"},
                 [{"type": "add_checklist", "title": "Приёмка", "template_id": "tA"},
                  {"type": "add_label", "label_id": world["l1"].pk},
                  {"type": "add_assignee", "user_id": U1}],
                 [{"type": "field", "field_id": world["f2"].pk, "op": "gt", "value": 3}])
    template = _to_template(rule.pk).json()
    resp = _draft(template["id"], _dept(world, "a"))
    assert resp.status_code == 200, resp.content
    body = resp.json()
    assert body["removed"] == []
    assert (body["trigger"], body["conditions"], body["actions"]) == (
        rule.trigger, rule.conditions, rule.actions)
    assert body["kind"] == "rule" and body["enabled"] is True
    assert body["name"] == template["name"] and body["icon"] == template["icon"]


def test_draft_other_board_strips_refs(world):
    f1, l1 = world["f1"], world["l1"]
    template = _template(HEAD_OPS, "rule", {"type": "moved"},
                         [{"type": "add_label", "label_id": l1.pk},
                          {"type": "add_checklist", "title": "Приёмка", "template_id": "tA"},
                          {"type": "add_assignee", "user_id": GONE},
                          {"type": "notify", "user_ids": [U1, GONE, U2], "text": "Привет"},
                          {"type": "notify", "user_ids": [GONE], "text": "Привет"}],
                         [{"type": "field", "field_id": f1.pk, "op": "equals", "value": "o1"}])
    resp = _draft(template.pk, _dept(world, "b"), who=HEAD_OPS)
    body = resp.json()
    assert body["conditions"][0] == {"type": "field", "field_id": None, "op": None, "value": None}
    assert body["actions"][0]["label_id"] == l1.pk
    assert body["actions"][1]["template_id"] is None
    assert body["actions"][2]["user_id"] is None
    assert body["actions"][3]["user_ids"] == [U1, U2]
    assert body["actions"][4]["user_ids"] == []
    assert _removed(resp) == [
        {"path": "conditions.0.field_id", "ref": "field", "id": f1.pk, "required": True},
        {"path": "actions.1.template_id", "ref": "template", "id": "tA", "required": True},
        {"path": "actions.2.user_id", "ref": "user", "id": GONE, "required": True},
        {"path": "actions.3.user_ids", "ref": "user", "id": GONE, "required": False},
        {"path": "actions.4.user_ids", "ref": "user", "id": GONE, "required": True},
    ]


def test_draft_deleted_label(world):
    from apps.tasks.models import Label

    l2 = world["l2"]
    theirs = _template(HEAD_OPS, "rule", {"type": "moved"},
                       [{"type": "add_label", "label_id": l2.pk}])
    mine = _template(HEAD_IT, "rule", {"type": "moved"},
                     [{"type": "add_label", "label_id": l2.pk}])
    Label.objects.filter(pk=l2.pk).delete()
    for template, board, who in ((theirs, "b", HEAD_OPS), (mine, "a", HEAD_IT)):
        resp = _draft(template.pk, _dept(world, board), who=who)
        assert resp.json()["actions"][0]["label_id"] is None
        assert _removed(resp) == [{"path": "actions.0.label_id", "ref": "label", "id": l2.pk,
                                   "required": True}]


def test_draft_null_is_legal_any(world):
    from apps.tasks.models import Label

    gone_label = world["l2"].pk
    Label.objects.filter(pk=gone_label).delete()
    cases = [
        ({"type": "label_added", "label_id": gone_label}, [{"type": "complete"}],
         {"path": "trigger.label_id", "ref": "label", "id": gone_label, "required": True},
         lambda body: body["trigger"]["label_id"], None),
        ({"type": "assignee_added", "user_id": GONE}, [{"type": "complete"}],
         {"path": "trigger.user_id", "ref": "user", "id": GONE, "required": True},
         lambda body: body["trigger"]["user_id"], None),
        ({"type": "moved"}, [{"type": "create_task", "summary": "x", "label_ids": [gone_label]}],
         {"path": "actions.0.label_ids", "ref": "label", "id": gone_label, "required": True},
         lambda body: body["actions"][0]["label_ids"], []),
    ]
    for trigger, actions, row, read, cleared in cases:
        template = _template(HEAD_IT, "rule", trigger, actions)
        resp = _draft(template.pk, _dept(world, "a"))
        assert _removed(resp) == [row]
        assert read(resp.json()) == cleared
    for trigger in ({"type": "label_added", "label_id": None},
                    {"type": "assignee_added", "user_id": None}):
        template = _template(HEAD_IT, "rule", trigger, [{"type": "complete"}])
        resp = _draft(template.pk, _dept(world, "a"))
        assert _removed(resp) == []
        assert resp.json()["trigger"] == trigger


def test_draft_options(world):
    from apps.tasks.models import BoardField

    f1 = world["f1"]
    rule = _rule(world, {"type": "field_changed", "field_id": f1.pk, "op": "equals", "value": "o2"},
                 [{"type": "set_field", "field_id": f1.pk, "value": "o2"},
                  {"type": "set_field", "field_id": f1.pk, "value": "o1"}])
    template = _to_template(rule.pk).json()
    rule.delete()
    BoardField.objects.filter(pk=f1.pk).update(
        options=[{"id": "o1", "name": "Стройка", "color": None}])
    resp = _draft(template["id"], _dept(world, "a"))
    body = resp.json()
    assert body["trigger"]["field_id"] == f1.pk and body["trigger"]["value"] is None
    assert body["actions"][0]["value"] is None
    assert body["actions"][1]["value"] == "o1"
    assert _removed(resp) == [
        {"path": "trigger.value", "ref": "option", "id": "o2", "required": True},
        {"path": "actions.0.value", "ref": "option", "id": "o2", "required": True},
    ]
    theirs = _template(HEAD_OPS, "rule", template["trigger"], template["actions"])
    other = _draft(theirs.pk, _dept(world, "b"), who=HEAD_OPS)
    assert [row["ref"] for row in _removed(other)] == ["field", "field", "field"]
    assert other.json()["trigger"]["op"] is None and other.json()["trigger"]["value"] is None


def test_draft_writes_nothing(world):
    template = _template(HEAD_OPS, "rule", {"type": "moved"},
                         [{"type": "add_assignee", "user_id": GONE}])
    before = _counts()
    assert _draft(template.pk, _dept(world, "b"), who=HEAD_OPS).status_code == 200
    assert _counts() == before


@pytest.mark.parametrize("case", ["а", "б", "в", "г", "д", "е"])
def test_draft_check_order(world, case):
    from apps.tasks.models import AutomationTemplate

    ok_payload = ({"type": "moved"}, [{"type": "complete"}])
    if case == "а":
        foreign = _template(HEAD_IT, "rule", *ok_payload)
        missing = _draft(999_999, "abc", who=HEAD_OPS)
        assert missing.status_code == 404
        assert missing.json() == {"detail": "Шаблон не найден"}
        for board in ("abc", "personal", _dept(world, "a"), _dept(world, "b")):
            resp = _draft(foreign.pk, board, who=HEAD_OPS)
            assert (resp.status_code, resp.content) == (404, missing.content), board
    elif case == "б":
        own = _template(HEAD_OPS, "rule", *ok_payload)
        details = set()
        for board in ("abc", "department:", "department:0", "personal:5", "team:1", "", None):
            resp = _draft(own.pk, board, who=HEAD_OPS)
            assert resp.status_code == 422, board
            assert resp.json()["code"] == "board_invalid", board
            details.add(resp.json()["detail"])
        assert details == {"Доска: personal, department:<id> или project:<id>"}
    elif case == "в":
        for who in (OUTSIDER, "admin"):
            own = _template(9 if who == "admin" else who, "rule", *ok_payload)
            resp = _draft(own.pk, "personal", who=who)
            assert resp.status_code == 422 and resp.json()["code"] == "board_automation_personal"
    elif case == "г":
        for who in (HEAD_OPS, OUTSIDER):
            own = _template(who, "rule", *ok_payload)
            assert _draft(own.pk, _dept(world, "a"), who=who).status_code == 404
    elif case == "д":
        own = _template(OUTSIDER, "rule", *ok_payload)
        assert _draft(own.pk, _dept(world, "b"), who=OUTSIDER).status_code == 403
    else:
        own = AutomationTemplate.objects.create(
            owner_id=OUTSIDER, name="Старый", kind="rule",
            payload={"trigger": {"type": "moved"}, "conditions": [],
                     "actions": [{"type": "no_such_action"}]})
        assert _draft(own.pk, _dept(world, "b"), who=OUTSIDER).status_code == 403


def _save(world, board, draft, who, name="Из шаблона"):
    org = world["org"]
    dept = org.it.id if board == "a" else org.ops.id
    body = {"kind": draft["kind"], "name": name, "icon": draft["icon"],
            "trigger": draft["trigger"], "conditions": draft["conditions"],
            "actions": draft["actions"], "enabled": True}
    return _post(f"/boards/departments/{dept}/automation", body, who=who)


def test_saving_draft_through_catalog(world):
    from apps.tasks.models import BoardField, Label

    fb = BoardField.objects.create(board_kind="department", board_id=world["org"].ops.id,
                                   name="Этап B", field_type="list", position="W",
                                   options=[{"id": "b1", "name": "Раз", "color": None},
                                            {"id": "b2", "name": "Два", "color": None}])
    template = _template(HEAD_OPS, "rule", {"type": "moved"},
                         [{"type": "add_checklist", "title": "Приёмка", "template_id": "tA"},
                          {"type": "add_assignee", "user_id": GONE}],
                         [{"type": "field", "field_id": world["f1"].pk, "op": "equals",
                           "value": "o1"}])
    draft = _draft(template.pk, _dept(world, "b"), who=HEAD_OPS).json()
    as_is = _save(world, "b", draft, HEAD_OPS)
    assert as_is.status_code == 422 and as_is.json()["code"] == "automation_invalid"
    filled = copy.deepcopy(draft)
    filled["conditions"][0] = {"type": "field", "field_id": fb.pk, "op": "equals", "value": "b1"}
    filled["actions"][1]["user_id"] = U1
    resp = _save(world, "b", filled, HEAD_OPS)
    assert resp.status_code == 201, resp.content

    option = _template(HEAD_OPS, "rule", {"type": "moved"}, [{"type": "complete"}],
                       [{"type": "field", "field_id": fb.pk, "op": "equals", "value": "b2"}])
    BoardField.objects.filter(pk=fb.pk).update(
        options=[{"id": "b1", "name": "Раз", "color": None}])
    draft = _draft(option.pk, _dept(world, "b"), who=HEAD_OPS).json()
    assert draft["conditions"][0]["value"] is None
    resp = _save(world, "b", draft, HEAD_OPS)
    assert resp.status_code == 422 and resp.json()["code"] == "automation_invalid"

    gone = world["l2"].pk
    Label.objects.filter(pk=gone).delete()
    any_label = _template(HEAD_OPS, "rule", {"type": "label_added", "label_id": gone},
                          [{"type": "complete"}])
    draft = _draft(any_label.pk, _dept(world, "b"), who=HEAD_OPS).json()
    assert draft["trigger"]["label_id"] is None
    assert _save(world, "b", draft, HEAD_OPS).status_code == 201


def test_draft_due_and_sort_by_field(world):
    rule_like = _template(HEAD_OPS, "rule", {"type": "moved"},
                          [{"type": "set_due", "mode": "field", "field_id": world["f3"].pk},
                           {"type": "set_due", "mode": "in_days", "days": 2}])
    resp = _draft(rule_like.pk, _dept(world, "b"), who=HEAD_OPS)
    actions = resp.json()["actions"]
    assert actions[0]["mode"] == "field" and actions[0]["field_id"] is None
    assert actions[1]["field_id"] is None and actions[1]["mode"] == "in_days"
    assert _removed(resp) == [{"path": "actions.0.field_id", "ref": "field",
                               "id": world["f3"].pk, "required": True}]
    button = _template(HEAD_OPS, "board_button", {"type": "board_button", "cards": None},
                       [{"type": "sort_column", "status": "todo", "by": "field",
                         "field_id": world["f2"].pk}])
    resp = _draft(button.pk, _dept(world, "b"), who=HEAD_OPS)
    action = resp.json()["actions"][0]
    assert action["by"] == "field" and action["field_id"] is None
    assert _removed(resp) == [{"path": "actions.0.field_id", "ref": "field",
                               "id": world["f2"].pk, "required": True}]


def test_draft_create_task_mixed_lists(world):
    from apps.tasks.models import Label

    l1, l2 = world["l1"], world["l2"]
    template = _template(HEAD_OPS, "rule", {"type": "moved"},
                         [{"type": "create_task", "summary": "Новая", "label_ids": [l1.pk, l2.pk],
                           "assignee_ids": [U1, GONE], "template_id": "tA"}])
    Label.objects.filter(pk=l2.pk).delete()
    resp = _draft(template.pk, _dept(world, "b"), who=HEAD_OPS)
    action = resp.json()["actions"][0]
    assert action["label_ids"] == [l1.pk]
    assert action["assignee_ids"] == [U1]
    assert action["template_id"] is None
    assert _removed(resp) == [
        {"path": "actions.0.label_ids", "ref": "label", "id": l2.pk, "required": False},
        {"path": "actions.0.assignee_ids", "ref": "user", "id": GONE, "required": False},
        {"path": "actions.0.template_id", "ref": "template", "id": "tA", "required": True},
    ]


# ── AC-25, AC-35: компания, вход, гейт ─────────────────────────────────

def _handles(rule_id, template_id, secret):
    return [
        ("post", f"/boards/automation/{rule_id}/to-template", "{not json"),
        ("get", "/automation-templates", None),
        ("delete", f"/automation-templates/{template_id}", None),
        ("post", f"/automation-templates/{template_id}/share", None),
        ("delete", f"/automation-templates/{template_id}/share", None),
        ("get", f"/automation-templates/shared/{secret}", None),
        ("post", f"/automation-templates/shared/{secret}/copy", None),
        ("get", f"/automation-templates/{template_id}/draft?board=abc", None),
    ]


def _call(method, path, raw, headers):
    if method == "post":
        return Client().post(f"{BASE}{path}", data=raw or "{}", content_type="application/json",
                             **headers)
    return getattr(Client(), method)(f"{BASE}{path}", **headers)


def test_no_company_403_on_every_handle(world):
    template = _own_template(world)
    secret = _share(template["id"])
    headers = {"HTTP_AUTHORIZATION": f"Bearer {token(is_superuser=True)}"}
    for method, path, raw in _handles(template["source_rule_id"], template["id"], secret):
        with CaptureQueriesContext(connection) as ctx:
            resp = _call(method, path, raw, headers)
        assert resp.status_code == 403, (path, resp.content)
        assert resp.json()["code"] == "company_required", path
        assert not any('"tasks_' in q["sql"] for q in ctx.captured_queries), path


def test_template_handles_auth_and_gate(world):
    template = _own_template(world)
    secret = _share(template["id"])
    nobody = auth(token(user_id=NOBODY, sub=str(NOBODY)))
    for method, path, raw in _handles(template["source_rule_id"], template["id"], secret):
        assert _call(method, path, raw, {"HTTP_X_HTQ_COMPANY": COMPANY}).status_code == 401, path
        assert _call(method, path, raw, nobody).status_code == 403, path


# ── AC-29, AC-34, AC-36…AC-43 ───────────────────────────────────────────

def test_hash_never_returned(world):
    from apps.tasks.models import AutomationTemplate

    template = _own_template(world)
    secret = _share(template["id"])
    responses = [
        _post(f"/automation-templates/{template['id']}/share"),
        _get("/automation-templates"),
        _draft(template["id"], _dept(world, "a")),
        _to_template(template["source_rule_id"]),
    ]
    digest = AutomationTemplate.objects.get(pk=template["id"]).share_token_hash
    new_secret = PATH.match(responses[0].json()["path"]).group(1)
    assert secret != new_secret
    responses += [_get(f"/automation-templates/shared/{new_secret}", who=EMP_IT),
                  _post(f"/automation-templates/shared/{new_secret}/copy", who=EMP_IT)]
    for resp in responses:
        assert resp.status_code in (200, 201), resp.content
        assert b"share_token_hash" not in resp.content
        assert digest.encode() not in resp.content


def test_copy_rule_handle_unchanged(world):
    from apps.tasks.models import AutomationRule

    rule = _rule(world, {"type": "moved"}, [{"type": "complete"}], name="Оригинал")
    resp = _post(f"/boards/automation/{rule.pk}/copy")
    assert resp.status_code == 201, resp.content
    made = AutomationRule.objects.get(pk=resp.json()["id"])
    assert (made.board_kind, made.board_id) == (rule.board_kind, rule.board_id)
    assert made.enabled is False


def test_shared_without_source_board_access(world):
    template = _own_template(world)
    secret = _share(template["id"])
    assert _get(f"/automation-templates/shared/{secret}", who=OUTSIDER).status_code == 200
    assert _post(f"/automation-templates/shared/{secret}/copy", who=OUTSIDER).status_code == 201


def test_ref_names_options_order(world):
    from apps.tasks.models import BoardField

    BoardField.objects.filter(pk=world["f1"].pk).update(options=[
        {"id": "o2", "name": "Сдача", "color": None},
        {"id": "o1", "name": "Стройка", "color": None}])
    rule = _rule(world, {"type": "field_changed", "field_id": world["f1"].pk, "op": "set"},
                 [{"type": "complete"}])
    body = _to_template(rule.pk).json()
    assert body["ref_names"]["fields"][str(world["f1"].pk)]["options"] == [
        {"id": "o2", "name": "Сдача"}, {"id": "o1", "name": "Стройка"}]
    plain = _rule(world, {"type": "moved"}, [{"type": "complete"}])
    assert _to_template(plain.pk).json()["ref_names"] == {"fields": {}, "templates": {}}


def test_strip_non_list_value_kept(world):
    template = _template(HEAD_IT, "rule",
                         {"type": "field_changed", "field_id": world["f3"].pk, "op": "equals",
                          "value": "2026-12-01"},
                         [{"type": "set_field", "field_id": world["f2"].pk, "value": 5}])
    resp = _draft(template.pk, _dept(world, "a"))
    assert _removed(resp) == []
    assert resp.json()["trigger"]["value"] == "2026-12-01"
    assert resp.json()["actions"][0]["value"] == 5


def test_outdated_template(world):
    from apps.tasks.models import AutomationTemplate

    template = AutomationTemplate.objects.create(
        owner_id=HEAD_IT, name="Старый", kind="rule",
        payload={"trigger": {"type": "moved"}, "conditions": [],
                 "actions": [{"type": "no_such_action"}]})
    before = _counts()
    resp = _draft(template.pk, _dept(world, "a"))
    assert resp.status_code == 422
    assert resp.json()["code"] == "automation_template_outdated"
    assert resp.json()["detail"] == ("Шаблон сохранён в прежнем виде автоматизаций — сохраните "
                                     "его заново с доски")
    assert "actions" not in resp.json() and "trigger" not in resp.json()
    assert _counts() == before
    secret = _share(template.pk)
    shared = _get(f"/automation-templates/shared/{secret}", who=EMP_IT)
    assert shared.status_code == 200
    assert shared.json()["actions"] == [{"type": "no_such_action"}]
    assert _post(f"/automation-templates/shared/{secret}/copy", who=EMP_IT).status_code == 201


def test_outdated_rule_to_template(world):
    from apps.tasks.models import AutomationRule, AutomationTemplate

    rule = _rule(world, {"type": "moved"}, [{"type": "complete"}])
    AutomationRule.objects.filter(pk=rule.pk).update(actions=[{"type": "no_such_action"}])
    resp = _to_template(rule.pk)
    assert resp.status_code == 422
    assert resp.json()["code"] == "automation_template_outdated"
    assert resp.json()["detail"] == ("Автоматизация сохранена в прежнем виде — откройте её и "
                                     "сохраните заново")
    assert not AutomationTemplate.objects.exists()
    good = _rule(world, {"type": "field_changed", "field_id": world["f2"].pk, "op": "set"},
                 [{"type": "complete"}])
    assert _to_template(good.pk).json()["ref_names"]["fields"]


def test_hidden_places_rule_template(world):
    from htqweb.errors import DomainError

    f3 = world["f3"].pk
    conditions = [{"type": "assigned", "who": "anyone", "user_id": G1},
                  {"type": "actor", "op": "automation", "user_id": G2}]
    actions = [{"type": "set_supervisor", "who": "actor", "user_id": G3},
               {"type": "set_due", "mode": "in_days", "days": 2, "field_id": f3}]
    template = _template(HEAD_OPS, "rule", {"type": "card_created"}, actions, conditions)
    resp = _draft(template.pk, _dept(world, "b"), who=HEAD_OPS)
    body = resp.json()
    assert _removed(resp) == []
    assert [c["user_id"] for c in body["conditions"]] == [None, None]
    assert body["actions"][0]["user_id"] is None and body["actions"][1]["field_id"] is None
    assert _save(world, "b", body, HEAD_OPS).status_code == 201

    with pytest.raises(DomainError) as exc:
        _with_company(lambda: catalog.validate(world["b"], "rule", {"type": "card_created"},
                                               copy.deepcopy(conditions), copy.deepcopy(actions)))
    assert exc.value.code == "automation_invalid"
    assert exc.value.details == {"user_ids": [G1, G2, G3]}

    visible = _template(HEAD_OPS, "rule", {"type": "card_created"},
                        [{"type": "set_supervisor", "who": "user", "user_id": G3},
                         {"type": "set_due", "mode": "field", "field_id": f3}],
                        [{"type": "assigned", "who": "user", "user_id": G1},
                         {"type": "actor", "op": "is", "user_id": G2}])
    rows = _removed(_draft(visible.pk, _dept(world, "b"), who=HEAD_OPS))
    assert [(r["path"], r["required"]) for r in rows] == [
        ("conditions.0.user_id", True), ("conditions.1.user_id", True),
        ("actions.0.user_id", True), ("actions.1.field_id", True)]


def test_hidden_places_board_button_template(world):
    f2 = world["f2"].pk
    trigger = {"type": "board_button", "cards": None}
    actions = [{"type": "sort_column", "status": "todo", "by": "due", "field_id": f2}]
    template = _template(HEAD_OPS, "board_button", trigger, actions)
    resp = _draft(template.pk, _dept(world, "b"), who=HEAD_OPS)
    assert _removed(resp) == []
    assert resp.json()["actions"][0]["field_id"] is None
    assert _save(world, "b", resp.json(), HEAD_OPS).status_code == 201
    _with_company(lambda: catalog.validate(world["b"], "board_button", trigger,
                                           [], copy.deepcopy(actions)))
    visible = _template(HEAD_OPS, "board_button", trigger,
                        [{"type": "sort_column", "status": "todo", "by": "field", "field_id": f2}])
    rows = _removed(_draft(visible.pk, _dept(world, "b"), who=HEAD_OPS))
    assert [(r["path"], r["required"]) for r in rows] == [("actions.0.field_id", True)]


def test_draft_normalized_defaults(world):
    from apps.tasks.models import AutomationTemplate

    payload = {"trigger": {"type": "moved"},
               "conditions": [{"type": "assigned", "user_id": U1}],
               "actions": [{"type": "complete"}]}
    template = AutomationTemplate.objects.create(owner_id=HEAD_IT, name="Без who", kind="rule",
                                                 payload=copy.deepcopy(payload))
    resp = _draft(template.pk, _dept(world, "a"))
    assert resp.json()["conditions"][0]["who"] == "anyone"
    assert AutomationTemplate.objects.get(pk=template.pk).payload == payload


def test_to_template_single_404_body(world):
    from apps.tasks.models import AutomationRule, AutomationTemplate

    from .org_fixtures import make_board

    foreign = _rule(world, {"type": "moved"}, [{"type": "complete"}], board="b")
    board = make_board("П-TPL", department=world["org"].ops)
    project_rule = AutomationRule.objects.create(
        board_kind="project", board_id=board.id, kind="rule", name="Проектное",
        trigger={"type": "moved"}, conditions=[], actions=[{"type": "complete"}], position="V")
    bodies = [_to_template(rule_id, who=EMP_IT).content
              for rule_id in (999_999, foreign.pk, project_rule.pk)]
    assert len(set(bodies)) == 1
    assert json.loads(bodies[0]) == {"detail": "Automation not found"}
    assert b"Board" not in bodies[0] and b"Project" not in bodies[0]
    assert not AutomationTemplate.objects.exists()


def test_migration_0039_only_create_model():
    from django.core.management import call_command
    from django.db.migrations.loader import MigrationLoader
    from django.db.migrations.operations import CreateModel

    call_command("makemigrations", "tasks", "--check", "--dry-run", verbosity=0)
    loader = MigrationLoader(None, ignore_no_migrations=True)
    migration = loader.disk_migrations[("tasks", "0039_automation_template")]
    assert migration.operations
    assert all(isinstance(op, CreateModel) for op in migration.operations)
