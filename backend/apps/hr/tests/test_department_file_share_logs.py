"""Токен ссылки на файл отдела не попадает в логи бэкенда (волна 2, R2.3б,
спека §2.3 п.18, AC-32).

``django.request`` пишет путь каждого 4xx (404 по ссылке, 422 на
``?mode=x``, 429 сверх лимита), а токен — часть пути. Фильтр
``htqweb.logmask.MaskSecretPaths`` стоит на самом логгере (``LOGGING``), и
запись приходит в ``caplog`` уже с ``***``.
"""
from __future__ import annotations

import logging

import pytest
from django.core.cache import cache
from django.test import Client, override_settings

from apps.media_files import views as media_views

from .test_department_file_shares import BASE, _FakeStorage, build_world, create_link


@pytest.fixture
def w(db, company_row, monkeypatch):
    store = _FakeStorage()
    monkeypatch.setattr(media_views, "get_storage", lambda bucket=None: store)
    monkeypatch.setattr("apps.notifications.interface.notify", lambda **kw: [])
    return build_world(company_row, store)


def _record_texts(records) -> list[str]:
    texts = []
    for record in records:
        texts.append(record.getMessage())
        texts.append(str(record.msg))
        texts.append(repr(record.args))
    return texts


@pytest.mark.django_db
@pytest.mark.parametrize("case", ["anon_404", "jwt_422", "jwt_429"])
def test_django_request_log_masks_token(w, caplog, case):
    token = create_link(w, "author", audience="anyone", confirm=True).json()["token"]
    if case == "anon_404":
        raw = "q" * 43
        call = lambda: w.anon().get(f"{BASE}/public/files/{raw}")  # noqa: E731
        expected_status, expected_path = 404, "/public/files/***"
    elif case == "jwt_422":
        raw = token
        call = lambda: Client().get(f"{BASE}/shared-files/{raw}?mode=x",  # noqa: E731
                                    **w.h("recipient"))
        expected_status, expected_path = 422, "/shared-files/***"
    else:
        raw = token
        call = lambda: Client().get(f"{BASE}/shared-files/{raw}",  # noqa: E731
                                    **w.h("recipient"))
        expected_status, expected_path = 429, "/shared-files/***"

    with override_settings(HR_FILE_SHARE_OPEN_LIMIT=1):
        cache.clear()
        if case == "jwt_429":
            assert call().status_code == 200
        with caplog.at_level(logging.WARNING, logger="django.request"):
            resp = call()

    assert resp.status_code == expected_status
    texts = _record_texts(caplog.records)
    assert all(raw not in text for text in texts)
    request_messages = [r.getMessage() for r in caplog.records if r.name == "django.request"]
    assert any(expected_path in m for m in request_messages), request_messages
