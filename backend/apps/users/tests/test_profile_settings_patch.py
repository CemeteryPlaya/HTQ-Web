"""``settings_patch`` у ``PATCH /api/users/v1/profile/me`` (волна 5, R5.1).

Спека: docs/plans/2026-12-02-review-fixes-wave5-spec.md §2.1, AC-1…AC-15.
Слияние верхнего уровня под ``SELECT … FOR UPDATE``, белый список ключей
(сегодня — один ``sidebar_hidden``), все проверки до записи, без кадровой
синхронизации. Помощники — как в ``test_profile_api.py``: ручка
самообслуживания, заголовок компании и роль ей не нужны.
"""

from __future__ import annotations

import json
from datetime import timedelta

import pytest
from django.db import connection
from django.db.models import Max
from django.test import Client
from django.test.utils import CaptureQueriesContext
from django.utils import timezone

from apps.users import views
from apps.users.models import User
from apps.users.services import profile_service

from .test_profile_api import BASE, _access_token, _patch_multipart, active_user  # noqa: F401

URL = f"{BASE}/profile/me"
SIDEBAR_ERROR = "settings_patch.sidebar_hidden must be a list of menu item ids"
PAST = timedelta(days=1)


def _seed(user: User, settings: dict) -> User:
    """Записать ``settings`` в базу и отодвинуть ``updated_at`` в прошлое.

    ``QuerySet.update`` не трогает ``auto_now``, поэтому значение ровно то,
    что задано, — дальше по нему видно, была ли запись.
    """
    User.objects.filter(pk=user.pk).update(settings=settings, updated_at=timezone.now() - PAST)
    return User.objects.get(pk=user.pk)


def _patch(user: User, data: dict):
    return _patch_multipart(Client(), URL, data, _access_token(user))


def _fresh(user: User) -> User:
    return User.objects.get(pk=user.pk)


@pytest.fixture
def hr_sync_calls(monkeypatch):
    """Счётчик кадровой синхронизации. Вьюха импортирует модуль ``apps.hr.
    interface`` внутри функции, поэтому подмена атрибута модуля работает."""
    calls: list[int] = []
    monkeypatch.setattr("apps.hr.interface.notice_user_profile_changed",
                        lambda user_id: calls.append(user_id))
    return calls


# ── AC-1, AC-2: слияние верхнего уровня, удаление ключа ─────────────────────


@pytest.mark.django_db
def test_patch_merges_top_level_keeps_other_keys(active_user):
    _seed(active_user, {"theme": "dark", "secondary_email": "a@b.kz"})
    resp = _patch(active_user, {"settings_patch": json.dumps({"sidebar_hidden": ["calendar", "files"]})})
    assert resp.status_code == 200, resp.content
    expected = {"theme": "dark", "secondary_email": "a@b.kz", "sidebar_hidden": ["calendar", "files"]}
    assert _fresh(active_user).settings == expected
    assert resp.json()["settings"] == expected


@pytest.mark.django_db
@pytest.mark.parametrize("value", [None, []])
def test_null_and_empty_list_remove_key(active_user, value):
    _seed(active_user, {"theme": "dark", "sidebar_hidden": ["calendar"]})
    resp = _patch(active_user, {"settings_patch": json.dumps({"sidebar_hidden": value})})
    assert resp.status_code == 200, resp.content
    assert _fresh(active_user).settings == {"theme": "dark"}
    assert resp.json()["settings"] == {"theme": "dark"}


@pytest.mark.django_db
def test_removing_absent_key_writes_nothing(active_user):
    before = _seed(active_user, {"theme": "dark"})
    resp = _patch(active_user, {"settings_patch": json.dumps({"sidebar_hidden": None})})
    assert resp.status_code == 200, resp.content
    after = _fresh(active_user)
    assert after.settings == {"theme": "dark"}
    assert after.updated_at == before.updated_at


# ── AC-3, AC-4: слияние читает базу под блокировкой ─────────────────────────


@pytest.mark.django_db
def test_merge_reads_database_not_stale_snapshot(active_user, monkeypatch):
    _seed(active_user, {"theme": "dark"})
    stale = _fresh(active_user)
    stale.settings = {}
    monkeypatch.setattr(views, "_get_profile_user", lambda request: stale)
    resp = _patch(active_user, {"settings_patch": json.dumps({"sidebar_hidden": ["calendar"]})})
    assert resp.status_code == 200, resp.content
    expected = {"theme": "dark", "sidebar_hidden": ["calendar"]}
    assert _fresh(active_user).settings == expected
    assert resp.json()["settings"] == expected


def _users_sql(queries) -> list[str]:
    return [q["sql"] for q in queries if '"users_user"' in q["sql"]]


@pytest.mark.django_db
def test_select_for_update_precedes_update(active_user):
    _seed(active_user, {})
    with CaptureQueriesContext(connection) as ctx:
        resp = _patch(active_user, {
            "settings_patch": json.dumps({"sidebar_hidden": ["calendar"]}),
            "display_name": "Новое имя",
        })
    assert resp.status_code == 200, resp.content
    sql = _users_sql(ctx.captured_queries)
    locks = [i for i, s in enumerate(sql) if "FOR UPDATE" in s]
    updates = [i for i, s in enumerate(sql) if s.lstrip().upper().startswith('UPDATE "USERS_USER"')]
    assert locks, sql
    assert updates, sql
    assert locks[0] < updates[0]
    fresh = _fresh(active_user)
    assert fresh.display_name == "Новое имя"
    assert fresh.settings == {"sidebar_hidden": ["calendar"]}


@pytest.mark.django_db
def test_no_for_update_without_patch(active_user):
    with CaptureQueriesContext(connection) as ctx:
        resp = _patch(active_user, {"display_name": "Без патча"})
    assert resp.status_code == 200, resp.content
    assert not [s for s in _users_sql(ctx.captured_queries) if "FOR UPDATE" in s]


# ── AC-5…AC-8: отказы до записи ─────────────────────────────────────────────


@pytest.mark.django_db
@pytest.mark.parametrize("patch", [{"theme": "x"}, {"sidebar_hidden": [], "x": 1}])
def test_unknown_key_rejected(active_user, patch):
    before = _seed(active_user, {"theme": "dark"})
    resp = _patch(active_user, {"settings_patch": json.dumps(patch)})
    assert resp.status_code == 400
    assert resp.json() == {"detail": "settings_patch: unknown key"}
    after = _fresh(active_user)
    assert after.settings == before.settings
    assert after.updated_at == before.updated_at


def _distinct_ids(n: int) -> list[str]:
    return [f"item-{i}" for i in range(n)]


INVALID_SIDEBAR_VALUES = [
    pytest.param("calendar", id="string"),
    pytest.param(5, id="number"),
    pytest.param({}, id="object"),
    pytest.param([1], id="element-number"),
    pytest.param([None], id="element-null"),
    pytest.param(["Calendar"], id="uppercase"),
    pytest.param([""], id="empty-string"),
    pytest.param(["-x"], id="leading-dash"),
    pytest.param(["a_b"], id="underscore"),
    pytest.param(["кал"], id="cyrillic"),
    pytest.param(["a" * 65], id="65-chars"),
    pytest.param(_distinct_ids(201), id="201-distinct"),
    pytest.param(["a\n"], id="trailing-newline"),  # У-1: re.fullmatch, а не re.match
]


@pytest.mark.django_db
@pytest.mark.parametrize("value", INVALID_SIDEBAR_VALUES)
def test_invalid_sidebar_hidden_rejected(active_user, value):
    before = _seed(active_user, {"theme": "dark"})
    resp = _patch(active_user, {"settings_patch": json.dumps({"sidebar_hidden": value})})
    assert resp.status_code == 400
    assert resp.json() == {"detail": SIDEBAR_ERROR}
    after = _fresh(active_user)
    assert after.settings == before.settings
    assert after.updated_at == before.updated_at


@pytest.mark.django_db
@pytest.mark.parametrize("value", [
    pytest.param(["a" * 64], id="64-chars"),
    pytest.param(["0-a"], id="digit-first"),
    pytest.param(_distinct_ids(200), id="200-distinct"),
])
def test_valid_sidebar_hidden_boundaries(active_user, value):
    _seed(active_user, {})
    resp = _patch(active_user, {"settings_patch": json.dumps({"sidebar_hidden": value})})
    assert resp.status_code == 200, resp.content
    assert _fresh(active_user).settings == {"sidebar_hidden": value}


@pytest.mark.django_db
def test_duplicates_removed_keeping_first_order(active_user):
    _seed(active_user, {})
    resp = _patch(active_user, {"settings_patch": json.dumps({"sidebar_hidden": ["a", "b", "a", "c", "b"]})})
    assert resp.status_code == 200, resp.content
    assert _fresh(active_user).settings == {"sidebar_hidden": ["a", "b", "c"]}

    ids = _distinct_ids(200)
    with_repeats = ids + ids[:50]
    assert len(with_repeats) == 250
    resp = _patch(active_user, {"settings_patch": json.dumps({"sidebar_hidden": with_repeats})})
    assert resp.status_code == 200, resp.content
    assert _fresh(active_user).settings == {"sidebar_hidden": ids}


INVALID_PATCH_PAYLOADS = [
    pytest.param("{oops", "settings_patch must be valid JSON", id="broken-json"),
    pytest.param("   ", "settings_patch must be valid JSON", id="whitespace"),
    pytest.param("[]", "settings_patch must be a JSON object", id="list"),
    pytest.param('"x"', "settings_patch must be a JSON object", id="json-string"),
    pytest.param("5", "settings_patch must be a JSON object", id="number"),
    # Слишком глубокая вложенность: json.loads бросает RecursionError, а не
    # ValueError, — без отдельной ветки ручка отвечала 500.
    pytest.param("[" * 100000, "settings_patch must be valid JSON", id="too-deep"),
]


@pytest.mark.django_db
@pytest.mark.parametrize(("text", "detail"), INVALID_PATCH_PAYLOADS)
def test_invalid_patch_payload_rejected(active_user, text, detail):
    before = _seed(active_user, {"theme": "dark"})
    resp = _patch(active_user, {"settings_patch": text})
    assert resp.status_code == 400
    assert resp.json() == {"detail": detail}
    after = _fresh(active_user)
    assert after.settings == before.settings
    assert after.updated_at == before.updated_at


@pytest.mark.django_db
def test_too_deep_full_settings_rejected(active_user):
    """Старое поле ``settings`` с той же глубокой вложенностью — тоже 400, а не 500."""
    before = _seed(active_user, {"theme": "dark"})
    resp = _patch(active_user, {"settings": "[" * 100000})
    assert resp.status_code == 400
    assert resp.json() == {"detail": "settings must be valid JSON"}
    assert _fresh(active_user).settings == before.settings


@pytest.mark.django_db
@pytest.mark.parametrize("text", ["{}", ""])
def test_empty_patch_writes_nothing(active_user, text):
    before = _seed(active_user, {"theme": "dark"})
    resp = _patch(active_user, {"settings_patch": text})
    assert resp.status_code == 200, resp.content
    after = _fresh(active_user)
    assert after.settings == {"theme": "dark"}
    assert after.updated_at == before.updated_at


# ── AC-9, AC-10: settings против settings_patch, патч вместе с полями ────────


@pytest.mark.django_db
@pytest.mark.parametrize(("settings_text", "patch_text"), [
    ('{"a": 1}', '{"sidebar_hidden": []}'),
    ("", "{}"),  # проверка — по наличию ключей, а не по содержимому
])
def test_settings_and_patch_mutually_exclusive(active_user, settings_text, patch_text):
    before = _seed(active_user, {"theme": "dark"})
    resp = _patch(active_user, {
        "settings": settings_text,
        "settings_patch": patch_text,
        "display_name": "Не должно сохраниться",
    })
    assert resp.status_code == 400
    assert resp.json() == {"detail": "settings and settings_patch are mutually exclusive"}
    after = _fresh(active_user)
    assert after.settings == before.settings
    assert after.display_name == before.display_name
    assert after.updated_at == before.updated_at


@pytest.mark.django_db
def test_patch_with_phone_applies_both(active_user):
    _seed(active_user, {"theme": "dark"})
    resp = _patch(active_user, {
        "settings_patch": json.dumps({"sidebar_hidden": ["calendar"]}),
        "phone": "+77001112233",
    })
    assert resp.status_code == 200, resp.content
    body = resp.json()
    expected = {"theme": "dark", "sidebar_hidden": ["calendar"]}
    assert body["phone"] == "+77001112233"
    assert body["settings"] == expected
    fresh = _fresh(active_user)
    assert fresh.phone == "+77001112233"
    assert fresh.settings == expected


# ── AC-11: кадровая синхронизация только при правке идентичности ────────────


@pytest.mark.django_db
def test_hr_sync_only_for_identity_fields(active_user, hr_sync_calls):
    _seed(active_user, {})
    resp = _patch(active_user, {"settings_patch": json.dumps({"sidebar_hidden": ["calendar"]})})
    assert resp.status_code == 200, resp.content
    assert hr_sync_calls == []

    resp = _patch(active_user, {
        "settings_patch": json.dumps({"sidebar_hidden": ["files"]}),
        "display_name": "Синк",
    })
    assert resp.status_code == 200, resp.content
    assert hr_sync_calls == [active_user.pk]

    resp = _patch(active_user, {"settings": json.dumps({"theme": "light"})})
    assert resp.status_code == 200, resp.content
    assert hr_sync_calls == [active_user.pk, active_user.pk]


# ── AC-12: updated_at в базе и в ответе ─────────────────────────────────────


@pytest.mark.django_db
def test_updated_at_in_database_and_response(active_user):
    before = _seed(active_user, {"theme": "dark"})

    resp = _patch(active_user, {"settings_patch": json.dumps({"sidebar_hidden": ["calendar"]})})
    assert resp.status_code == 200, resp.content
    changed = _fresh(active_user)
    assert changed.updated_at > before.updated_at
    assert resp.json()["updated_at"] == changed.updated_at.isoformat()

    resp = _patch(active_user, {"settings_patch": json.dumps({"sidebar_hidden": ["calendar"]})})
    assert resp.status_code == 200, resp.content
    same = _fresh(active_user)
    assert same.updated_at == changed.updated_at
    assert resp.json()["updated_at"] == changed.updated_at.isoformat()

    resp = _patch(active_user, {
        "settings_patch": json.dumps({"sidebar_hidden": ["files"]}),
        "phone": "+77005556677",
    })
    assert resp.status_code == 200, resp.content
    final = _fresh(active_user)
    assert resp.json()["updated_at"] == final.updated_at.isoformat()
    assert resp.json()["settings"] == final.settings == {"theme": "dark", "sidebar_hidden": ["files"]}


# ── AC-13: разбор — чистая функция ──────────────────────────────────────────


REJECTED_PATCH_TEXTS = (
    [json.dumps(p) for p in ({"theme": "x"}, {"sidebar_hidden": [], "x": 1})]
    + [json.dumps({"sidebar_hidden": p.values[0]}) for p in INVALID_SIDEBAR_VALUES]
    + [p.values[0] for p in INVALID_PATCH_PAYLOADS]
)


@pytest.mark.django_db
def test_parse_settings_patch_is_pure(django_assert_num_queries):
    for text in REJECTED_PATCH_TEXTS:
        with django_assert_num_queries(0):
            with pytest.raises(profile_service.InvalidSettingsPatch):
                profile_service.parse_settings_patch(text)
    with django_assert_num_queries(0):
        assert profile_service.parse_settings_patch("") == {}
        assert profile_service.parse_settings_patch("{}") == {}
        assert profile_service.parse_settings_patch('{"sidebar_hidden": []}') == {"sidebar_hidden": None}
        assert profile_service.parse_settings_patch('{"sidebar_hidden": ["a", "a", "b"]}') == {
            "sidebar_hidden": ["a", "b"],
        }


# ── AC-15: учётка пропала до блокировки ─────────────────────────────────────


@pytest.mark.django_db
def test_user_vanished_before_lock_returns_404(active_user, monkeypatch, hr_sync_calls):
    before = _seed(active_user, {"theme": "dark"})
    missing_pk = (User.objects.aggregate(m=Max("pk"))["m"] or 0) + 1000
    ghost = User(
        pk=missing_pk, username=active_user.username, email=active_user.email,
        first_name=active_user.first_name, last_name=active_user.last_name,
        status=active_user.status, settings={},
    )
    monkeypatch.setattr(views, "_get_profile_user", lambda request: ghost)
    count = User.objects.count()

    resp = _patch(active_user, {
        "settings_patch": json.dumps({"sidebar_hidden": ["calendar"]}),
        "display_name": "Призрак",
    })

    assert resp.status_code == 404
    assert resp.json() == {"detail": "User not found"}
    assert User.objects.count() == count
    after = _fresh(active_user)
    assert after.settings == before.settings
    assert after.display_name == before.display_name
    assert after.updated_at == before.updated_at
    assert hr_sync_calls == []
