"""Сторож полноты таблицы мест ссылок ``catalog.REF_PLACES`` (волна 4, п.12, AC-27).

Полноту проверяет не сама таблица, а обход моделей шагов каталога: триггеры
всех видов автоматизации (``TRIGGER_TYPES``), члены объединений ``Condition`` и
``Action`` и вложенные модели их полей. Поле-ссылка (вид ``PARAM_KINDS`` из
``label|labels|field|person|people|template``) без строки таблицы — падение;
``value`` рядом с ``field_id`` — строка вида ``option``; ссылка во вложенной
модели — падение (таблица вложенных путей не поддерживает).

Вторая половина — по каждой строке таблицы шаг с чужой ссылкой вычищается
``strip_foreign`` на доске B, а строка ``removed`` появляется только при
видимом месте.
"""

from __future__ import annotations

import types
import typing
from typing import Literal, Union

import pytest
from pydantic import BaseModel, TypeAdapter

from apps.tasks.models import AutomationKind
from apps.tasks.services.automation import catalog

#: Вид параметра (``PARAM_KINDS``) → вид ссылки строки таблицы.
REF_OF_KIND = {"label": "label", "labels": "label", "field": "field", "person": "user",
               "people": "user", "template": "template"}


def _unwrap(annotation) -> list:
    """Аннотация → её «листья»: Optional, list, Annotated, Union разворачиваются."""
    origin = typing.get_origin(annotation)
    if origin is typing.Annotated:
        return _unwrap(typing.get_args(annotation)[0])
    if origin in (Union, types.UnionType, list, tuple, set, frozenset):
        return [leaf for arg in typing.get_args(annotation) for leaf in _unwrap(arg)]
    return [annotation]


def _models(annotation) -> list[type[BaseModel]]:
    return [m for m in _unwrap(annotation) if isinstance(m, type) and issubclass(m, BaseModel)]


def _roots() -> list[tuple[str, type[BaseModel]]]:
    roots = [("trigger", model) for kind in catalog.TRIGGER_TYPES
             for model in _models(catalog.TRIGGER_TYPES[kind])]
    roots += [("condition", model) for model in _models(catalog.Condition)]
    roots += [("action", model) for model in _models(catalog.Action)]
    return roots


def _problems() -> list[str]:
    known = {(place.role, step_type, place.param, place.ref)
             for place in catalog.REF_PLACES for step_type in place.types}
    problems = []
    for role, model in _roots():
        for step_type in catalog._keys(model):
            stack = [(model, False)]
            while stack:
                current, nested = stack.pop()
                fields = current.model_fields
                for name, info in fields.items():
                    stack.extend((leaf, True) for leaf in _models(info.annotation))
                    ref = REF_OF_KIND.get(catalog.PARAM_KINDS.get(name, ""))
                    if ref is not None:
                        if nested:
                            problems.append(f"{role} {step_type} {name}: вложенная ссылка — "
                                            "таблица вложенных путей не поддерживает")
                        elif (role, step_type, name, ref) not in known:
                            problems.append(f"{role} {step_type} {name}: нет строки REF_PLACES")
                    if (name == "value" and "field_id" in fields and not nested
                            and (role, step_type, "value", "option") not in known):
                        problems.append(f"{role} {step_type} value: нет строки option")
    return problems


def test_trigger_types_cover_every_kind():
    assert set(catalog.TRIGGER_TYPES) == set(AutomationKind)
    for kind in AutomationKind:
        assert (catalog.TRIGGERS_BY_KIND[kind].json_schema()
                == TypeAdapter(catalog.TRIGGER_TYPES[kind]).json_schema())


def test_every_ref_field_has_a_place():
    assert _problems() == []
    assert len(catalog.REF_PLACES) == 25


class _NewKindTrigger(catalog._Spec):
    type: Literal["new_kind"]
    label_id: int | None = None


class _NewCondition(catalog._Spec):
    type: Literal["has_people"]
    user_ids: list[int] = []


class _NestedUser(catalog._Spec):
    user_id: int | None = None


class _NestedTrigger(catalog._Spec):
    type: Literal["nested_trigger"]
    cards: _NestedUser | None = None


def test_guard_catches_new_kind_label_id(monkeypatch):
    monkeypatch.setitem(catalog.TRIGGER_TYPES, "new_kind", _NewKindTrigger)
    assert _problems() == ["trigger new_kind label_id: нет строки REF_PLACES"]


def test_guard_catches_condition_user_ids(monkeypatch):
    monkeypatch.setattr(catalog, "Condition",
                        Union[tuple(_models(catalog.Condition)) + (_NewCondition,)])
    assert _problems() == ["condition has_people user_ids: нет строки REF_PLACES"]


def test_guard_catches_nested_user_id(monkeypatch):
    monkeypatch.setitem(catalog.TRIGGER_TYPES, AutomationKind.BOARD_BUTTON,
                        Union[catalog.BoardButtonTrigger, _NestedTrigger])
    assert _problems() == ["trigger nested_trigger user_id: вложенная ссылка — "
                           "таблица вложенных путей не поддерживает"]


# ── вторая половина: каждая строка вычищается ──────────────────────────

#: Обязательные параметры шага, чтобы он разобрался каталогом.
STEP_BASE = {
    "field_changed": {"op": "set"}, "field": {"op": "set"}, "notify": {"text": "Привет"},
    "add_checklist": {"title": "Чек-лист"}, "create_task": {"summary": "Новая"},
    "create_subtask": {"summary": "Под"}, "increment_field": {"by": 1},
    "shift_field_date": {"days": 2}, "sort_column": {"status": "todo"},
}
#: Место видно / скрыто — параметры шага (остальные места видны всегда).
SHOWN = {
    "assigned": ({"who": "user"}, {"who": "anyone"}),
    "actor": ({"op": "is"}, {"op": "automation"}),
    "set_supervisor": ({"who": "user"}, {"who": "actor"}),
    "set_due": ({"mode": "field"}, {"mode": "in_days"}),
    "sort_column": ({"by": "field"}, {"by": "due"}),
}
#: Вариант: видимый шаг (``when`` истинно) и скрытый (у условия — ``op=set``).
OPTION_SHOWN = {"field_changed": {"op": "equals"}, "field": {"op": "equals"},
                "set_field": {"mode": "value"}}


def _automation(role, step):
    if role == "trigger":
        return "rule", {"trigger": step, "conditions": [], "actions": [{"type": "complete"}]}
    if role == "condition":
        return "rule", {"trigger": {"type": "moved"}, "conditions": [step],
                        "actions": [{"type": "complete"}]}
    if step["type"] == "sort_column":
        return "board_button", {"trigger": {"type": "board_button", "cards": None},
                                "conditions": [], "actions": [step]}
    return "rule", {"trigger": {"type": "moved"}, "conditions": [], "actions": [step]}


def _walk(value):
    if isinstance(value, dict):
        for item in value.values():
            yield from _walk(item)
    elif isinstance(value, list):
        for item in value:
            yield from _walk(item)
    else:
        yield value


@pytest.mark.django_db
def test_strip_foreign_clears_every_place():
    from apps.tasks.models import BoardField
    from htqweb.tenancy.context import reset_company, set_company

    from .automation_helpers import dept_board, members
    from .helpers import COMPANY
    from .org_fixtures import HEAD_OPS, make_org

    org = make_org()
    members(HEAD_OPS)
    board_b = dept_board(org.ops)
    own = BoardField.objects.create(board_kind="department", board_id=org.ops.id, name="Список",
                                    field_type="list", position="V",
                                    options=[{"id": "ok", "name": "Есть", "color": None}])
    checked = 0
    for n, place in enumerate(catalog.REF_PLACES, 1):
        for step_type in sorted(place.types):
            base = {"type": step_type, **STEP_BASE.get(step_type, {})}
            if place.ref == "option":
                foreign = f"zz{n}"
                base.update({"field_id": own.pk, "value": foreign, **OPTION_SHOWN[step_type]})
                variants = [(base, True)]
            else:
                foreign = f"zz{n}" if place.ref == "template" else 9_000_000 + n
                base[place.param] = [foreign] if place.many else foreign
                if step_type in SHOWN:
                    visible, hidden = SHOWN[step_type]
                    variants = [({**base, **visible}, True), ({**base, **hidden}, False)]
                else:
                    variants = [(base, True)]
            for step, shown in variants:
                kind, payload = _automation(place.role, step)
                token = set_company(COMPANY)
                try:
                    t, c, a, removed = catalog.strip_foreign(board_b, kind, payload)
                finally:
                    reset_company(token)
                where = (n, step_type, place.param, shown)
                assert foreign not in list(_walk({"t": t, "c": c, "a": a})), where
                assert len(removed) == (1 if shown else 0), (where, removed)
                if shown:
                    assert removed[0]["ref"] == place.ref, where
                    assert removed[0]["required"] is True, where
                checked += 1
    assert checked > len(catalog.REF_PLACES)
