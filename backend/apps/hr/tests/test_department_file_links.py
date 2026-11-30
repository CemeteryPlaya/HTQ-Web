"""Ссылка, карточка и описание файла отдела (волна 2, R2.2, спека §2.2).

``GET department-files/<id>/link`` — подписанная ссылка на 5 минут
(``mode=inline|attachment``), ``GET``/``PATCH department-files/<id>`` —
карточка и описание, ``mime_type``/``updated_at`` в выдаче файла. Без
контекста компании новые ручки отвечают 403 ``company_required`` раньше
любого запроса к таблицам ``hr_*`` (G-21).

Контекст компании — как ``apps/hr/tests/conftest.py::hr_admin_auth``:
фикстура ``company_row``, заголовок ``X-HTQ-Company`` и claim ``company``.
Ключи ответов проверяются подмножеством: R2.3а добавит ``can_share`` и
``shares``.
"""
from __future__ import annotations

import datetime
import uuid
from urllib.parse import parse_qs, urlsplit

import pytest
from django.db import connection
from django.test import Client
from django.test.utils import CaptureQueriesContext
from django.utils import timezone

from apps.hr.models import Department, DepartmentFile, DepartmentFileFolder, Employee, Position
from apps.media_files import views as media_views
from apps.media_files.models import FileMetadata
from apps.users.models import User, UserStatus
from htqweb.authn.jwt import issue_token_pair

BASE = "/api/hr/v1"
CONTENT = b"%PDF-1.4 test"
NO_COMPANY = {
    "detail": "Файлы отдела доступны только на адресе компании",
    "code": "company_required",
}


class _FakeStorage:
    def __init__(self):
        self.objects: dict[str, bytes] = {}

    def save(self, path, data, content_type=None):
        self.objects[path] = data

    def open(self, path, byte_range=None):
        data = self.objects[path]
        if byte_range is not None:
            start, end = byte_range
            return data[start : end + 1]
        return data

    def delete(self, path):
        self.objects.pop(path, None)

    def exists(self, path):
        return path in self.objects

    def size(self, path):
        return len(self.objects[path])


@pytest.fixture(autouse=True)
def storage(monkeypatch):
    store = _FakeStorage()
    monkeypatch.setattr(media_views, "get_storage", lambda bucket=None: store)
    return store


def _user(username: str, *, is_staff: bool = False) -> User:
    user = User.objects.create(
        username=username, email=f"{username}@htq.test", password="x",
        status=UserStatus.ACTIVE, is_staff=is_staff,
    )
    user.set_password("S3cret!Pass1")
    user.save()
    return user


def _auth(user: User, company: str | None) -> dict:
    if company is None:
        return {"HTTP_AUTHORIZATION": f"Bearer {issue_token_pair(user)['access']}"}
    token = issue_token_pair(user, company_slug=company)["access"]
    return {"HTTP_X_HTQ_COMPANY": company, "HTTP_AUTHORIZATION": f"Bearer {token}"}


_WEIGHTS = iter(range(100, 100_000))


def _employee(dep: Department, user: User) -> Employee:
    pos = Position.objects.create(title=f"Должность {user.username}", department=dep,
                                  weight=next(_WEIGHTS))
    return Employee.objects.create(
        first_name="Иван", last_name=user.username, email=user.email, department=dep,
        position=pos, hire_date=datetime.date(2024, 1, 9), user_id=user.id,
    )


def _file(storage, dep: Department, *, name="report.final.pdf", mime="application/pdf",
          file_folder=None, description="старое") -> DepartmentFile:
    meta = FileMetadata.objects.create(
        path=f"hr_department/2026/11/{uuid.uuid4().hex}/original",
        original_filename=name, owner_id=1, size=len(CONTENT), mime=mime,
        is_public=False, kind="document", scope="hr_department",
    )
    storage.save(meta.path, CONTENT)
    return DepartmentFile.objects.create(
        department=dep, file_folder=file_folder, media_file_id=str(meta.id), name=name,
        file_url=f"/api/media/v1/files/{meta.id}", file_size=len(CONTENT), mime_type=mime,
        uploaded_by_user_id=1, uploaded_by_name="Автор", description=description,
    )


@pytest.fixture
def world(db, company_row, storage):
    dep = Department.objects.create(name="ИТ", path="it")
    other_dep = Department.objects.create(name="Бухгалтерия", path="buh")
    member = _user("member")
    _employee(dep, member)
    outsider = _user("outsider")
    _employee(other_dep, outsider)
    admin = _user("boss", is_staff=True)
    folder = DepartmentFileFolder.objects.create(department=dep, name="Договоры")
    row = _file(storage, dep, file_folder=folder)
    return {
        "company": company_row, "dep": dep, "folder": folder, "row": row,
        "member": _auth(member, company_row), "outsider": _auth(outsider, company_row),
        "admin": _auth(admin, company_row), "member_user": member,
    }


def _link(client_kwargs, file_id, mode=None):
    url = f"{BASE}/department-files/{file_id}/link"
    if mode is not None:
        url += f"?mode={mode}"
    return Client().get(url, **client_kwargs)


def _expires(body) -> datetime.datetime:
    return datetime.datetime.fromisoformat(body["expires_at"].replace("Z", "+00:00"))


@pytest.mark.django_db
def test_link_inline_signed(world):
    resp = _link(world["member"], world["row"].id)

    assert resp.status_code == 200, resp.content
    body = resp.json()
    q = parse_qs(urlsplit(body["url"]).query)
    assert "sig" in q and "exp" in q
    assert "dl" not in q
    delta = (_expires(body) - timezone.now()).total_seconds()
    assert 0 < delta <= 300


@pytest.mark.django_db
def test_link_attachment_end_to_end(world):
    resp = _link(world["member"], world["row"].id, "attachment")

    assert resp.status_code == 200
    url = resp.json()["url"]
    assert "dl=1" in url
    got = Client(HTTP_X_HTQ_COMPANY=world["company"]).get(url)
    assert got.status_code == 200
    assert got["Content-Disposition"].startswith("attachment")
    assert got.content == CONTENT


@pytest.mark.django_db
def test_link_bad_mode_422(world):
    assert _link(world["member"], world["row"].id, "preview").status_code == 422


@pytest.mark.django_db
def test_link_access_matrix(world):
    resp = _link(world["outsider"], world["row"].id)
    assert resp.status_code == 403
    assert resp.json() == {"detail": "Department access denied"}

    assert _link(world["admin"], world["row"].id).status_code == 200

    resp = _link(world["member"], 999_999)
    assert resp.status_code == 404
    assert resp.json() == {"detail": "Department file not found"}

    Department.objects.filter(pk=world["dep"].pk).update(is_active=False)
    resp = _link(world["member"], world["row"].id)
    assert resp.status_code == 404
    assert resp.json() == {"detail": "Department not found"}


@pytest.mark.django_db
def test_link_stored_file_missing(world):
    FileMetadata.objects.filter(pk=world["row"].media_file_id).update(deleted_at=timezone.now())

    resp = _link(world["member"], world["row"].id)
    assert resp.status_code == 404
    assert resp.json()["detail"] == "Файл не найден в хранилище"

    DepartmentFile.objects.filter(pk=world["row"].pk).delete()
    resp = _link(world["member"], world["row"].id)
    assert resp.status_code == 404
    assert resp.json() == {"detail": "Department file not found"}


@pytest.mark.django_db
def test_detail_fields(world, storage):
    resp = Client().get(f"{BASE}/department-files/{world['row'].id}", **world["member"])

    assert resp.status_code == 200, resp.content
    body = resp.json()
    expected = {
        "id": world["row"].id, "folder": world["dep"].id, "file_folder": world["folder"].id,
        "name": "report.final.pdf", "file_size": len(CONTENT), "description": "старое",
        "mime_type": "application/pdf", "extension": "pdf", "department_name": "ИТ",
        "file_folder_name": "Договоры", "can_edit": True,
    }
    assert set(expected) <= set(body)
    assert {k: body[k] for k in expected} == expected
    for key in ("file", "file_url", "uploaded_by", "uploaded_by_name", "created_at", "updated_at"):
        assert key in body

    root = _file(storage, world["dep"], name="README", mime="text/plain")
    body = Client().get(f"{BASE}/department-files/{root.id}", **world["member"]).json()
    assert body["file_folder_name"] is None
    assert body["extension"] == ""

    upper = _file(storage, world["dep"], name="Отчёт.DOCX")
    body = Client().get(f"{BASE}/department-files/{upper.id}/", **world["member"]).json()
    assert body["extension"] == "docx"


@pytest.mark.django_db
def test_patch_description_bumps_updated_at(world):
    row = world["row"]
    past = timezone.now() - datetime.timedelta(hours=1)
    DepartmentFile.objects.filter(pk=row.pk).update(updated_at=past)
    before = DepartmentFile.objects.get(pk=row.pk)

    resp = Client().patch(
        f"{BASE}/department-files/{row.id}", data={"description": "новое"},
        content_type="application/json", **world["member"],
    )

    assert resp.status_code == 200, resp.content
    assert resp.json()["description"] == "новое"
    after = DepartmentFile.objects.get(pk=row.pk)
    assert after.description == "новое"
    assert after.updated_at > before.updated_at
    assert (after.name, after.file_size, after.created_at) == (
        before.name, before.file_size, before.created_at)


@pytest.mark.django_db
def test_patch_validation_and_access(world):
    url = f"{BASE}/department-files/{world['row'].id}"

    resp = Client().patch(url, data={"description": "x" * 2001},
                          content_type="application/json", **world["member"])
    assert resp.status_code == 422
    resp = Client().patch(url, data={"name": "x"},
                          content_type="application/json", **world["member"])
    assert resp.status_code == 422
    resp = Client().patch(url, data={"description": "чужое"},
                          content_type="application/json", **world["outsider"])
    assert resp.status_code == 403
    assert resp.json() == {"detail": "Department access denied"}
    assert DepartmentFile.objects.get(pk=world["row"].pk).description == "старое"


@pytest.mark.django_db
def test_delete_and_put(world):
    url = f"{BASE}/department-files/{world['row'].id}"
    assert Client().put(url, data={}, content_type="application/json",
                        **world["member"]).status_code == 405
    assert Client().delete(url, **world["member"]).status_code == 204
    assert not DepartmentFile.objects.filter(pk=world["row"].pk).exists()


@pytest.mark.django_db
def test_list_has_mime_and_updated_at(world):
    resp = Client().get(f"{BASE}/department-files/?folder={world['dep'].id}", **world["member"])

    assert resp.status_code == 200
    (item,) = resp.json()
    row = world["row"]
    expected = {
        "id": row.id, "folder": world["dep"].id, "file_folder": world["folder"].id,
        "name": row.name, "file": row.file_url, "file_url": row.file_url,
        "file_size": row.file_size, "uploaded_by": 1, "uploaded_by_name": "Автор",
        "description": "старое", "mime_type": "application/pdf",
    }
    assert {k: item[k] for k in expected} == expected
    assert "created_at" in item and "updated_at" in item
    datetime.datetime.fromisoformat(item["updated_at"])


@pytest.mark.django_db
def test_inactive_department_all_404(world):
    Department.objects.filter(pk=world["dep"].pk).update(is_active=False)
    file_id = world["row"].id
    url = f"{BASE}/department-files/{file_id}"
    responses = [
        Client().get(url, **world["member"]),
        Client().patch(url, data={"description": "новое"},
                       content_type="application/json", **world["member"]),
        Client().delete(url, **world["member"]),
        _link(world["member"], file_id),
    ]
    for resp in responses:
        assert resp.status_code == 404, resp.content
        assert resp.json() == {"detail": "Department not found"}
    assert DepartmentFile.objects.filter(pk=file_id).exists()
    assert DepartmentFile.objects.get(pk=file_id).description == "старое"


@pytest.mark.django_db
def test_no_company_context_403_before_hr_queries(world):
    headers = _auth(world["member_user"], None)
    file_id = world["row"].id
    url = f"{BASE}/department-files/{file_id}"
    # Прогрев кэша ServiceStatus (G-11): первый запрос читает реестр.
    Client().get(f"{url}/link", **headers)

    calls = [
        lambda: Client().get(f"{url}/link", **headers),
        lambda: Client().get(url, **headers),
        lambda: Client().patch(url, data={"description": "новое"},
                               content_type="application/json", **headers),
    ]
    for call in calls:
        with CaptureQueriesContext(connection) as ctx:
            resp = call()
        assert resp.status_code == 403
        assert resp.json() == NO_COMPANY
        hr_sql = [q["sql"] for q in ctx.captured_queries if '"hr_' in q["sql"]]
        assert hr_sql == []
    assert DepartmentFile.objects.get(pk=file_id).description == "старое"

    assert Client().delete(url, **headers).status_code == 204
