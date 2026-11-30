"""Ссылка на файл отдела — выпуск и открытие (волна 2, R2.3а, спека §2.3
п.6, п.12, AC-12, AC-13, AC-15…AC-22а).

Построитель мира — из ``test_department_file_shares.py`` (обычные функции,
не фикстуры). Один 404 на все отказы (G-19): тело и три заголовка
побайтно одинаковы; различие — в журнале (``reason``) и в логе
``share_link_denied``.
"""
from __future__ import annotations

import hashlib
import logging

import pytest
from django.core.cache import cache
from django.test import Client, override_settings
from django.utils import timezone

from apps.companies.models import Company, CompanyMembership, CompanyStatus
from apps.hr.models import Department, DepartmentFile, DepartmentFileShare, DepartmentFileShareEvent
from apps.media_files import views as media_views
from htqweb.authn.jwt import issue_token_pair

from .test_department_file_shares import BASE, _FakeStorage, build_world, create_link, make_file

SECRET_HEADERS = ("Cache-Control", "X-Robots-Tag", "Referrer-Policy")


@pytest.fixture
def storage(monkeypatch):
    store = _FakeStorage()
    monkeypatch.setattr(media_views, "get_storage", lambda bucket=None: store)
    return store


@pytest.fixture
def w(db, company_row, storage, monkeypatch):
    monkeypatch.setattr("apps.notifications.interface.notify", lambda **kw: [])
    return build_world(company_row, storage)


def _link(w, audience="members", **kw) -> str:
    resp = create_link(w, "author", audience=audience,
                       confirm=True if audience == "anyone" else None, **kw)
    assert resp.status_code == 201, resp.content
    return resp.json()["token"]


def _jwt_open(w, who, token, query="", **extra):
    return Client().get(f"{BASE}/shared-files/{token}{query}", **w.h(who, **extra))


def _anon_open(w, token, query="", **extra):
    return w.anon(**extra).get(f"{BASE}/public/files/{token}{query}")


def _assert_secret_headers(resp):
    assert resp["Cache-Control"] == "no-store"
    assert resp["X-Robots-Tag"] == "noindex, nofollow"
    assert resp["Referrer-Policy"] == "no-referrer"
    assert "," not in resp["Referrer-Policy"]


# ── выпуск ──────────────────────────────────────────────────────────────

@pytest.mark.django_db
@pytest.mark.parametrize("variant", ["default", "public_base_url", "evil_hosts"])
def test_create_link_returns_path_and_hashes_token(w, variant):
    extra = {}
    if variant == "evil_hosts":
        extra = {"HTTP_HOST": "backend-web:8000", "HTTP_X_FORWARDED_HOST": "evil.example"}
    if variant == "public_base_url":
        with override_settings(PUBLIC_BASE_URL="https://htq.group"):
            resp = create_link(w, "author")
    else:
        resp = create_link(w, "author", **extra)

    assert resp.status_code == 201, resp.content
    body = resp.json()
    token = body["token"]
    assert len(token) == 43
    assert body["path"] == "/s/f/" + token
    assert "url" not in body
    assert not body["path"].startswith(("http:", "https:", "//"))
    assert "token_hash" not in body
    share = DepartmentFileShare.objects.get(kind="link")
    assert share.token_hash == hashlib.sha256(token.encode()).hexdigest()
    for model in (DepartmentFileShare, DepartmentFileShareEvent):
        for row in model.objects.values():
            assert all(token not in str(v) for v in row.values())


@pytest.mark.django_db
def test_anyone_link_requires_confirm_external(w):
    for confirm in (None, False):
        resp = create_link(w, "author", audience="anyone", confirm=confirm)
        assert resp.status_code == 422
        assert resp.json()["detail"] == "Подтвердите, что файл станет доступен вне компании"
    assert create_link(w, "author", audience="anyone", confirm=True).status_code == 201
    assert DepartmentFileShare.objects.count() == 1


# ── открытие ────────────────────────────────────────────────────────────

@pytest.mark.django_db
@pytest.mark.parametrize("audience", ["members", "anyone"])
def test_jwt_open_link(w, audience):
    token = _link(w, audience)

    resp = _jwt_open(w, "recipient", token)

    assert resp.status_code == 200, resp.content
    body = resp.json()
    assert "sig=" in body["link"]["url"]
    assert "Анна" in body["shared_by_name"]
    assert "company_name" not in body
    assert body["file"] == {"name": "Отчёт.pdf", "mime_type": "application/pdf",
                            "extension": "pdf", "file_size": w.row.file_size}
    assert body["audience"] == audience
    event = DepartmentFileShareEvent.objects.filter(action="opened").get()
    assert event.actor_user_id == w.uid("recipient")
    assert DepartmentFileShare.objects.get(kind="link").download_count == 1


@pytest.mark.django_db
def test_anonymous_open_anyone_link(w):
    token = _link(w, "anyone")

    resp = _anon_open(w, token)

    assert resp.status_code == 200, resp.content
    body = resp.json()
    assert body["company_name"] == w.company.name
    assert "shared_by_name" not in body
    event = DepartmentFileShareEvent.objects.filter(action="opened").get()
    assert event.actor_user_id is None
    # Байты по выданной ссылке отдаются без JWT.
    got = Client().get(body["link"]["url"])
    assert got.status_code == 200


@pytest.mark.django_db
def test_all_denials_identical_404(w, storage):
    unknown = "x" * 43
    revoked = _link(w, "anyone")
    DepartmentFileShare.objects.filter(token_hash=hashlib.sha256(revoked.encode()).hexdigest()
                                       ).update(revoked_at=timezone.now())
    expired = _link(w, "anyone")
    DepartmentFileShare.objects.filter(token_hash=hashlib.sha256(expired.encode()).hexdigest()
                                       ).update(expires_at=timezone.now())
    members = _link(w, "members")
    alive = _link(w, "anyone")
    gone_file = make_file(storage, w.dep, "Удалённый.pdf")
    gone = _link(w, "anyone", file_id=gone_file.id)
    DepartmentFile.objects.filter(pk=gone_file.pk).delete()

    responses = [
        _anon_open(w, unknown),
        _anon_open(w, revoked),
        _anon_open(w, expired),
        _anon_open(w, gone),
        _anon_open(w, members),
        Client().get(f"{BASE}/public/files/{alive}"),  # без заголовка компании
    ]
    Department.objects.filter(pk=w.dep.pk).update(is_active=False)
    responses.append(_anon_open(w, alive))

    first = responses[0]
    assert first.status_code == 404
    assert first.json() == {"detail": "Link not found"}
    for resp in responses:
        assert resp.status_code == 404
        assert resp.content == first.content
        for name in SECRET_HEADERS:
            assert resp[name] == first[name]
        _assert_secret_headers(resp)


@pytest.mark.django_db
def test_denials_write_event_and_log(w, storage, caplog):
    tokens = {reason: _link(w, "anyone") for reason in ("revoked", "expired", "department_gone")}
    tokens["audience"] = _link(w, "members")
    gone_file = make_file(storage, w.dep, "Удалённый.pdf")
    tokens["file_gone"] = _link(w, "anyone", file_id=gone_file.id)

    def share_of(token):
        return DepartmentFileShare.objects.filter(
            token_hash=hashlib.sha256(token.encode()).hexdigest())

    share_of(tokens["revoked"]).update(revoked_at=timezone.now())
    share_of(tokens["expired"]).update(expires_at=timezone.now())
    DepartmentFile.objects.filter(pk=gone_file.pk).delete()

    with caplog.at_level(logging.WARNING):
        for reason in ("revoked", "expired", "file_gone", "audience"):
            assert _anon_open(w, tokens[reason]).status_code == 404
        Department.objects.filter(pk=w.dep.pk).update(is_active=False)
        assert _anon_open(w, tokens["department_gone"]).status_code == 404
        before = DepartmentFileShareEvent.objects.count()
        assert _anon_open(w, "y" * 43).status_code == 404
        assert DepartmentFileShareEvent.objects.count() == before

    for reason, token in tokens.items():
        event = DepartmentFileShareEvent.objects.get(share=share_of(token).get(), action="denied")
        assert event.reason == reason
    denied = [r for r in caplog.records if "share_link_denied" in r.getMessage()]
    assert len(denied) == 6
    assert any("action=file_unknown" in r.getMessage() for r in denied)


@pytest.mark.django_db
def test_mode_attachment_and_invalid(w):
    token = _link(w, "anyone")
    assert "dl=1" in _jwt_open(w, "recipient", token, "?mode=attachment").json()["link"]["url"]
    assert "dl=1" in _anon_open(w, token, "?mode=attachment").json()["link"]["url"]
    for resp in (_jwt_open(w, "recipient", token, "?mode=x"), _anon_open(w, token, "?mode=x")):
        assert resp.status_code == 422
        _assert_secret_headers(resp)


@pytest.mark.django_db
def test_revoked_membership_jwt_404(w):
    token = _link(w, "members")
    CompanyMembership.objects.filter(user_id=w.uid("recipient")).delete()
    cache.clear()

    resp = _jwt_open(w, "recipient", token)

    assert resp.status_code == 404
    assert resp.json() == {"detail": "Link not found"}


@pytest.mark.django_db
def test_open_limits_ip_and_user(w):
    token = _link(w, "anyone")
    with override_settings(HR_FILE_SHARE_OPEN_LIMIT=2):
        cache.clear()
        ip_a = {"HTTP_X_REAL_IP": "10.0.0.1"}
        assert _anon_open(w, token, **ip_a).status_code == 200
        assert _anon_open(w, token, **ip_a).status_code == 200
        resp = _anon_open(w, token, **ip_a)
        assert resp.status_code == 429
        assert int(resp["Retry-After"]) >= 1
        assert resp.json()["code"] == "rate_limited"
        _assert_secret_headers(resp)
        assert _anon_open(w, token, HTTP_X_REAL_IP="10.0.0.2").status_code == 200

        cache.clear()
        same_ip = {"HTTP_X_REAL_IP": "10.9.9.9"}
        for who in ("recipient", "outsider"):
            for _ in range(2):
                assert _jwt_open(w, who, token, **same_ip).status_code == 200
        assert _jwt_open(w, "recipient", token, **same_ip).status_code == 429
        w.add("third", w.other)
        assert _jwt_open(w, "third", token, **same_ip).status_code == 200


@pytest.mark.django_db
@pytest.mark.parametrize("limit", [0, -5])
def test_open_limit_below_one_works_as_one(w, limit):
    token = _link(w, "anyone")
    with override_settings(HR_FILE_SHARE_OPEN_LIMIT=limit):
        cache.clear()
        assert _anon_open(w, token).status_code == 200
        assert _anon_open(w, token).status_code == 429
        assert _jwt_open(w, "recipient", token).status_code == 200
        assert _jwt_open(w, "recipient", token).status_code == 429


@pytest.mark.django_db
@pytest.mark.parametrize("status", [200, 404, 422, 429])
def test_link_responses_carry_secret_headers(w, status):
    token = _link(w, "anyone")
    query = "?mode=x" if status == 422 else ""
    path_token = "z" * 43 if status == 404 else token
    with override_settings(HR_FILE_SHARE_OPEN_LIMIT=1):
        cache.clear()
        if status == 429:
            _anon_open(w, token)
            _jwt_open(w, "recipient", token)
        responses = [_anon_open(w, path_token, query), _jwt_open(w, "recipient", path_token, query)]
    for resp in responses:
        assert resp.status_code == status, resp.content
        _assert_secret_headers(resp)


@pytest.mark.django_db
def test_gate_exceptions(w, caplog):
    token = _link(w, "anyone")
    Company.objects.filter(slug=w.slug).update(status=CompanyStatus.ARCHIVED)
    cache.clear()
    before = DepartmentFileShareEvent.objects.count()

    with caplog.at_level(logging.WARNING):
        for resp in (_anon_open(w, token), _jwt_open(w, "recipient", token)):
            assert resp.status_code == 404
            assert resp.json() == {"detail": "Компания не найдена"}
    assert DepartmentFileShareEvent.objects.count() == before
    assert "share_link_denied" not in caplog.text

    Company.objects.filter(slug=w.slug).update(status=CompanyStatus.ACTIVE)
    cache.clear()
    other_claim = issue_token_pair(w.users["recipient"], company_slug="some-other")["access"]
    resp = Client().get(f"{BASE}/shared-files/{token}", HTTP_X_HTQ_COMPANY=w.slug,
                        HTTP_AUTHORIZATION=f"Bearer {other_claim}")
    assert resp.status_code == 403
    assert resp.json() == {"detail": "Forbidden"}
    resp = Client().get(f"{BASE}/shared-files/{token}", HTTP_X_HTQ_COMPANY=w.slug)
    assert resp.status_code == 401
