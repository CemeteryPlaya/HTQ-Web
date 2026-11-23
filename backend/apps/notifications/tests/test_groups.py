"""Группы событий уведомлений для Telegram."""

from __future__ import annotations

import ast
import re
from pathlib import Path

from apps.notifications.services.groups import GROUPS, KEYS, group_of

_ORDER = ["tasks", "calendar", "signoff", "bpp", "tender", "hr", "conference", "digest", "other"]
_APPS = Path(__file__).resolve().parents[2]


def test_group_of_by_event_prefix():
    assert group_of("tasks.task") == "tasks"
    assert group_of("tasks.task_due") == "tasks"
    assert group_of("tasks.calendar_reminder") == "calendar"
    assert group_of("signoff.awaiting_you") == "signoff"
    assert group_of("bpp.budget_approved") == "bpp"
    assert group_of("tender.offer_received") == "tender"
    assert group_of("conference.media_ready") == "conference"
    assert group_of("digest.daily") == "digest"
    assert group_of("nobody.knows") == "other"


def test_target_type_wins_over_event():
    assert group_of("tasks.hr_identity_request", "hr_identity_request") == "hr"
    assert group_of("tasks.conference_session", "conference_session") == "conference"
    assert group_of("tasks.calendar_event", "calendar_event") == "calendar"


def test_groups_order_and_keys():
    assert [g.key for g in GROUPS] == _ORDER
    assert KEYS == frozenset(_ORDER)


def _literal_prefix(node: ast.AST) -> str | None:
    if isinstance(node, ast.Constant) and isinstance(node.value, str):
        return node.value
    if isinstance(node, ast.JoinedStr) and node.values:
        first = node.values[0]
        if isinstance(first, ast.Constant) and isinstance(first.value, str):
            return first.value
    return None


def _imports_notifications(tree: ast.AST, source: str) -> bool:
    return "apps.notifications" in source or bool(re.search(r"\b_?notify\(", source))


def _collect() -> dict[str, set[str]]:
    found: dict[str, set[str]] = {}
    for path in _APPS.rglob("*.py"):
        parts = set(path.parts)
        if "tests" in parts or "migrations" in parts:
            continue
        source = path.read_text(encoding="utf-8")
        try:
            tree = ast.parse(source)
        except SyntaxError:
            continue
        rel = str(path.relative_to(_APPS))

        def add(value: str | None) -> None:
            if value and "." in value:
                found.setdefault(value, set()).add(rel)

        notif = _imports_notifications(tree, source)
        for node in ast.walk(tree):
            if isinstance(node, ast.Call):
                for kw in node.keywords:
                    if kw.arg == "event":
                        add(_literal_prefix(kw.value))
        if notif:
            for node in tree.body:
                if isinstance(node, ast.Assign) and len(node.targets) == 1:
                    t = node.targets[0]
                    if isinstance(t, ast.Name) and re.fullmatch(r"EVENT\w*", t.id):
                        add(_literal_prefix(node.value))
    return found


def test_every_known_event_has_a_group():
    from apps.signoff.services.engine import _CENTER_TITLES

    found = _collect()
    for kind in _CENTER_TITLES:
        found.setdefault(kind if "." in kind else f"signoff.{kind}", {"signoff/services/engine.py"})
    missing = {ev: sorted(files) for ev, files in found.items() if group_of(ev) == "other"}
    assert not missing, f"События без группы: {missing}"
