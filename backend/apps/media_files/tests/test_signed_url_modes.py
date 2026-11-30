"""``media_files.interface.signed_url`` — подписанная ссылка с режимом
«показать / скачать» (волна 2, R2.1, спека §2.1).

Режим «скачать» (``dl=1``) входит в подпись: ресурс подписи —
``"<uuid>#dl"``. Знак ``#`` не встречается ни в id, ни в имени варианта
(``"<uuid>:<variant>"``), поэтому подпись «скачать» не проверяется ни как
оригинал, ни как вариант, а снять или дописать ``&dl=1`` в адресе нельзя,
не сломав её.

Хранилище — подмена на границе ``htqweb.storage`` (тот же приём, что
``_RecordingStorage`` в ``test_serving_api.py``; скопирован, а не
импортирован: фикстуры чужого тест-модуля не тянем).
"""

from __future__ import annotations

import time
import uuid
from urllib.parse import parse_qs, urlsplit

import pytest
from django.test import Client
from django.utils import timezone

from apps.core.models import ServiceStatus
from apps.core.services import ServiceDisabled
from apps.media_files import views
from apps.media_files.interface import signed_url
from apps.media_files.models import FileMetadata
from apps.media_files.services.url_service import build_file_url
from apps.users.models import User, UserStatus
from htqweb.authn.jwt import issue_token_pair
from htqweb.storage import verify

BASE = "/api/media/v1/files"
CONTENT = b"0123456789"  # 10 байт — легко резать диапазоном


class _RecordingStorage:
    def __init__(self):
        self.objects: dict[str, tuple[bytes, str | None]] = {}

    def save(self, path, data, content_type=None):
        self.objects[path] = (data, content_type)

    def open(self, path, byte_range=None):
        data = self.objects[path][0]
        if byte_range is not None:
            start, end = byte_range
            return data[start : end + 1]
        return data

    def delete(self, path):
        self.objects.pop(path, None)

    def exists(self, path):
        return path in self.objects

    def size(self, path):
        return len(self.objects[path][0])


@pytest.fixture
def fake_storage(monkeypatch):
    storage = _RecordingStorage()
    monkeypatch.setattr(views, "get_storage", lambda bucket=None: storage)
    return storage


@pytest.fixture
def owner(db):
    u = User.objects.create(
        username="sig-owner", email="sig-owner@htq.test", password="x",
        status=UserStatus.ACTIVE,
    )
    u.set_password("S3cret!")
    u.save()
    return u


def _make_file(storage, *, owner_id, is_public=False, mime="application/pdf",
               name="отчёт.pdf") -> FileMetadata:
    meta = FileMetadata.objects.create(
        path=f"hr_department/2026/11/{uuid.uuid4().hex}/original",
        original_filename=name,
        owner_id=owner_id,
        size=len(CONTENT),
        mime=mime,
        is_public=is_public,
        kind="document",
        scope="hr_department",
    )
    storage.save(meta.path, CONTENT, mime)
    return meta


def _query(url: str) -> dict[str, str]:
    return {k: v[0] for k, v in parse_qs(urlsplit(url).query).items()}


def _auth(user) -> dict:
    return {"HTTP_AUTHORIZATION": f"Bearer {issue_token_pair(user)['access']}"}


@pytest.mark.django_db
def test_signed_url_inline_pdf(fake_storage, owner):
    meta = _make_file(fake_storage, owner_id=owner.id)

    link = signed_url(meta.id, ttl=300)

    assert set(link) == {"url", "exp"}
    assert urlsplit(link["url"]).path == f"{BASE}/{meta.id}"
    q = _query(link["url"])
    assert "sig" in q and "exp" in q
    assert "dl" not in q
    assert int(q["exp"]) == link["exp"]
    assert abs(link["exp"] - time.time() - 300) <= 2


@pytest.mark.django_db
@pytest.mark.parametrize(("mime", "expected"), [
    ("application/pdf", "inline"),
    ("text/plain", "attachment"),
    ("image/svg+xml", "attachment"),
])
def test_inline_disposition_by_mime(fake_storage, owner, mime, expected):
    meta = _make_file(fake_storage, owner_id=owner.id, mime=mime, name="file")

    resp = Client().get(signed_url(meta.id, ttl=300)["url"])

    assert resp.status_code == 200
    assert resp["Content-Disposition"].startswith(expected)


@pytest.mark.django_db
def test_attachment_url_and_header(fake_storage, owner):
    meta = _make_file(fake_storage, owner_id=owner.id)

    url = signed_url(meta.id, ttl=300, disposition="attachment")["url"]

    assert "&dl=1" in url
    resp = Client().get(url)
    assert resp.status_code == 200
    assert resp["Content-Disposition"].startswith("attachment")
    assert "filename*=utf-8''" in resp["Content-Disposition"]
    assert resp.content == CONTENT


@pytest.mark.django_db
def test_mode_tampering_rejected(fake_storage, owner):
    meta = _make_file(fake_storage, owner_id=owner.id)
    attachment = signed_url(meta.id, ttl=300, disposition="attachment")["url"]
    inline = signed_url(meta.id, ttl=300)["url"]

    assert Client().get(attachment.replace("&dl=1", "")).status_code == 401
    assert Client().get(inline + "&dl=1").status_code == 401


@pytest.mark.django_db
def test_attachment_signature_does_not_open_variant(fake_storage, owner):
    meta = _make_file(fake_storage, owner_id=owner.id)
    q = _query(signed_url(meta.id, ttl=300, disposition="attachment")["url"])

    resp = Client().get(f"{BASE}/{meta.id}/thumb_256?sig={q['sig']}&exp={q['exp']}")

    assert resp.status_code == 401


@pytest.mark.django_db
@pytest.mark.parametrize("disposition", [None, "attachment"])
def test_expired_signature_both_modes(fake_storage, owner, monkeypatch, disposition):
    meta = _make_file(fake_storage, owner_id=owner.id)
    url = signed_url(meta.id, ttl=60, disposition=disposition)["url"]

    real_time = time.time
    monkeypatch.setattr("htqweb.storage.signed_url.time.time", lambda: real_time() + 120)

    assert Client().get(url).status_code == 401


@pytest.mark.django_db
def test_expired_exp_in_query_both_modes(fake_storage, owner):
    meta = _make_file(fake_storage, owner_id=owner.id)
    for disposition in (None, "attachment"):
        url = signed_url(meta.id, ttl=300, disposition=disposition)["url"]
        q = _query(url)
        stale = url.replace(f"exp={q['exp']}", f"exp={int(time.time()) - 10}")
        assert Client().get(stale).status_code == 401


@pytest.mark.django_db
def test_signed_url_validation(fake_storage, owner):
    meta = _make_file(fake_storage, owner_id=owner.id)
    for kwargs in ({"ttl": 59}, {"ttl": 86401}, {"ttl": 300, "disposition": "download"}):
        with pytest.raises(ValueError):
            signed_url(meta.id, **kwargs)

    assert signed_url("not-a-uuid", ttl=300) is None
    assert signed_url(uuid.uuid4(), ttl=300) is None
    gone = _make_file(fake_storage, owner_id=owner.id)
    FileMetadata.objects.filter(pk=gone.pk).update(deleted_at=timezone.now())
    assert signed_url(gone.id, ttl=300) is None
    # Границы включительно.
    assert signed_url(meta.id, ttl=60) is not None
    assert signed_url(meta.id, ttl=86400, disposition="inline") is not None


@pytest.mark.django_db
def test_owner_jwt_and_public_dl(fake_storage, owner):
    private = _make_file(fake_storage, owner_id=owner.id)
    resp = Client().get(f"{BASE}/{private.id}?dl=1", **_auth(owner))
    assert resp.status_code == 200
    assert resp["Content-Disposition"].startswith("attachment")
    # Без dl=1 владелец получает прежний inline у PDF.
    resp = Client().get(f"{BASE}/{private.id}", **_auth(owner))
    assert resp["Content-Disposition"].startswith("inline")
    # Значение dl, отличное от 1, — как его отсутствие.
    resp = Client().get(f"{BASE}/{private.id}?dl=yes", **_auth(owner))
    assert resp["Content-Disposition"].startswith("inline")

    public = _make_file(fake_storage, owner_id=owner.id, is_public=True)
    url = signed_url(public.id, ttl=300, disposition="attachment")["url"]
    assert url.endswith("?dl=1")
    assert "sig" not in _query(url)
    resp = Client().get(url)
    assert resp.status_code == 200
    assert resp["Content-Disposition"].startswith("attachment")


@pytest.mark.django_db
def test_range_by_signed_url(fake_storage, owner):
    meta = _make_file(fake_storage, owner_id=owner.id, mime="video/mp4", name="clip.mp4")

    resp = Client().get(signed_url(meta.id, ttl=300)["url"], HTTP_RANGE="bytes=2-5")

    assert resp.status_code == 206
    assert resp["Content-Range"] == "bytes 2-5/10"
    assert resp.content == CONTENT[2:6]


@pytest.mark.django_db
def test_media_disabled_raises(fake_storage, owner):
    meta = _make_file(fake_storage, owner_id=owner.id)
    ServiceStatus.objects.update_or_create(app_label="media", defaults={"enabled": False})

    with pytest.raises(ServiceDisabled):
        signed_url(meta.id, ttl=300)


@pytest.mark.django_db
def test_build_file_url_defaults_unchanged(fake_storage, owner):
    meta = _make_file(fake_storage, owner_id=owner.id)

    url, exp = build_file_url(meta)
    assert urlsplit(url).path == f"{BASE}/{meta.id}"
    q = _query(url)
    assert verify(str(meta.id), q["sig"], int(q["exp"]))
    assert "dl" not in q

    url, _ = build_file_url(meta, "thumb_256")
    assert urlsplit(url).path == f"{BASE}/{meta.id}/thumb_256"
    q = _query(url)
    assert verify(f"{meta.id}:thumb_256", q["sig"], int(q["exp"]))
    assert not verify(str(meta.id), q["sig"], int(q["exp"]))

    url, _ = build_file_url(meta, attachment=True)
    q = _query(url)
    assert q["dl"] == "1"
    assert verify(f"{meta.id}#dl", q["sig"], int(q["exp"]))
    assert not verify(str(meta.id), q["sig"], int(q["exp"]))

    with pytest.raises(ValueError):
        build_file_url(meta, "thumb_256", attachment=True)
