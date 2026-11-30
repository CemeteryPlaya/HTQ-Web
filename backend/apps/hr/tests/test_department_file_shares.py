"""«Поделиться» файлом отдела — доступ сотруднику, права, журнал (волна 2,
R2.3а, спека §2.3 п.1–13а, AC-1…AC-11, AC-14, AC-23…AC-28, AC-30, AC-33).

Ссылки (``kind="link"``, открытие по токену) — в соседнем
``test_department_file_share_links.py``; общий построитель мира — здесь,
обычными функциями (``build_world``), без фикстур чужого модуля.

Контекст компании — как ``apps/hr/tests/conftest.py::hr_admin_auth``:
фикстура ``company_row``, заголовок ``X-HTQ-Company`` и claim ``company``.
``notifications.interface.notify`` подменён шпионом через атрибут модуля:
сервис зовёт его как ``notifications_interface.notify``, поэтому шпион видит
вызов, а импорт по имени сделал бы проверку «вызван один раз» красной.
"""
from __future__ import annotations

import datetime
import importlib
import inspect
import itertools
import logging
import uuid
from dataclasses import dataclass, field

import pytest
from django.core.management import call_command
from django.db import IntegrityError, connection, transaction
from django.db.migrations.operations import AddConstraint, AddIndex, CreateModel
from django.test import Client
from django.test.utils import CaptureQueriesContext
from django.utils import timezone

from apps.access.models import Role, RoleAssignment, ScopeKind
from apps.companies.models import Company, CompanyMembership
from apps.core.models import ServiceStatus
from apps.hr.models import (
    Department,
    DepartmentFile,
    DepartmentFileShare,
    DepartmentFileShareEvent,
    Employee,
    EmployeeStatus,
    Position,
)
from apps.hr.services import department_file_share_service as share_svc
from apps.media_files import views as media_views
from apps.media_files.models import FileMetadata
from apps.notifications import interface as notifications_interface
from apps.users.models import User, UserStatus
from htqweb.authn.jwt import decode_token, issue_token_pair

BASE = "/api/hr/v1"
CONTENT = b"%PDF-1.4 shared"
NO_COMPANY = {
    "detail": "Файлы отдела доступны только на адресе компании",
    "code": "company_required",
}
REAL_NOTIFY = notifications_interface.notify
_SEQ = itertools.count(1)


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


# ── построитель мира (общий с test_department_file_share_links.py) ──────

def make_user(username: str, *, is_staff=False, status=UserStatus.ACTIVE,
              first="", last="") -> User:
    return User.objects.create(
        username=username, email=f"{username}@htq.test", password="x", status=status,
        is_staff=is_staff, first_name=first, last_name=last,
    )


def make_employee(dep: Department, user: User, *, status=EmployeeStatus.ACTIVE,
                  is_deleted=False) -> Employee:
    n = next(_SEQ)
    pos = Position.objects.create(title=f"Должность {n}", department=dep, weight=1000 + n)
    return Employee.objects.create(
        first_name=user.first_name or "Имя", last_name=user.last_name or user.username,
        email=user.email, department=dep, position=pos, hire_date=datetime.date(2024, 1, 9),
        user_id=user.id, status=status, is_deleted=is_deleted,
    )


def make_file(storage, dep: Department, name="Отчёт.pdf") -> DepartmentFile:
    meta = FileMetadata.objects.create(
        path=f"hr_department/2026/11/{uuid.uuid4().hex}/original",
        original_filename=name, owner_id=1, size=len(CONTENT), mime="application/pdf",
        is_public=False, kind="document", scope="hr_department",
    )
    storage.save(meta.path, CONTENT)
    return DepartmentFile.objects.create(
        department=dep, media_file_id=str(meta.id), name=name,
        file_url=f"/api/media/v1/files/{meta.id}", file_size=len(CONTENT),
        mime_type="application/pdf", uploaded_by_user_id=1, uploaded_by_name="Автор",
    )


def auth(user: User, company: str | None, **extra) -> dict:
    if company is None:
        headers = {"HTTP_AUTHORIZATION": f"Bearer {issue_token_pair(user)['access']}"}
    else:
        token = issue_token_pair(user, company_slug=company)["access"]
        headers = {"HTTP_X_HTQ_COMPANY": company, "HTTP_AUTHORIZATION": f"Bearer {token}"}
    headers.update(extra)
    return headers


@dataclass
class World:
    slug: str
    company: Company
    storage: _FakeStorage
    dep: Department
    other: Department
    row: DepartmentFile
    users: dict[str, User] = field(default_factory=dict)
    employees: dict[str, Employee] = field(default_factory=dict)

    def h(self, who: str, **extra) -> dict:
        return auth(self.users[who], self.slug, **extra)

    def uid(self, who: str) -> int:
        return self.users[who].id

    def add_member(self, user: User, *, login_allowed=True) -> None:
        CompanyMembership.objects.create(company=self.company, user_id=user.id,
                                         login_allowed=login_allowed)

    def add(self, who: str, dep: Department | None, *, member=True, **kw) -> User:
        user = make_user(who, **{k: v for k, v in kw.items() if k in ("is_staff", "first", "last")})
        self.users[who] = user
        if dep is not None:
            self.employees[who] = make_employee(
                dep, user, **{k: v for k, v in kw.items() if k in ("status", "is_deleted")})
        if member:
            self.add_member(user)
        return user

    def anon(self, **extra) -> Client:
        return Client(HTTP_X_HTQ_COMPANY=self.slug, **extra)


def build_world(slug: str, storage) -> World:
    company = Company.objects.get(slug=slug)
    dep = Department.objects.create(name="ИТ", path="it")
    other = Department.objects.create(name="Бухгалтерия", path="buh")
    w = World(slug=slug, company=company, storage=storage, dep=dep, other=other,
              row=make_file(storage, dep))
    w.add("author", dep, first="Анна", last="Авторова")      # A — сотрудник отдела
    w.add("colleague", dep, first="Дмитрий", last="Коллегов")  # D — сотрудник отдела
    w.add("recipient", other, first="Борис", last="Получателев")  # B — из другого отдела
    w.add("outsider", other, first="Олег", last="Чужов")      # O — другой отдел
    w.add("admin", None, is_staff=True)                     # is_elevated без карточки
    return w


def share_users(w: World, who: str, user_ids, days=None, file_id=None, **extra):
    body = {"kind": "user", "user_ids": user_ids}
    if days is not None:
        body["expires_in_days"] = days
    return Client().post(f"{BASE}/department-files/{file_id or w.row.id}/shares", data=body,
                         content_type="application/json", **w.h(who, **extra))


def create_link(w: World, who: str, audience="members", confirm=None, file_id=None,
                days=None, **extra):
    body = {"kind": "link", "audience": audience}
    if confirm is not None:
        body["confirm_external"] = confirm
    if days is not None:
        body["expires_in_days"] = days
    return Client().post(f"{BASE}/department-files/{file_id or w.row.id}/shares", data=body,
                         content_type="application/json", **w.h(who, **extra))


def approx_days(value: str | datetime.datetime, days: int) -> bool:
    if isinstance(value, str):
        value = datetime.datetime.fromisoformat(value)
    expected = timezone.now() + datetime.timedelta(days=days)
    return abs((value - expected).total_seconds()) < 60


def hr_role(w: World, user: User, *, scope_kind, scope_id=None) -> None:
    RoleAssignment.objects.create(
        company_slug=w.slug, user_id=user.id, role=Role.objects.get(code="hr-lead"),
        scope_kind=scope_kind, scope_id=scope_id,
    )


# ── фикстуры ────────────────────────────────────────────────────────────

@pytest.fixture
def storage(monkeypatch):
    store = _FakeStorage()
    monkeypatch.setattr(media_views, "get_storage", lambda bucket=None: store)
    return store


@pytest.fixture
def notify_calls(monkeypatch):
    calls: list[dict] = []

    def spy(**kwargs):
        calls.append(kwargs)
        return []

    monkeypatch.setattr("apps.notifications.interface.notify", spy)
    return calls


@pytest.fixture
def w(db, company_row, storage, notify_calls):
    return build_world(company_row, storage)


def _events(**kw):
    return list(DepartmentFileShareEvent.objects.filter(**kw).order_by("id"))


# ── модели и миграция ───────────────────────────────────────────────────

@pytest.mark.django_db
def test_migration_0049_only_two_tables():
    call_command("makemigrations", "hr", "--check", "--dry-run", verbosity=0)
    migration = importlib.import_module("apps.hr.migrations.0049_department_file_shares").Migration
    created = [op.name for op in migration.operations if isinstance(op, CreateModel)]
    assert created == ["DepartmentFileShare", "DepartmentFileShareEvent"]
    for op in migration.operations:
        assert isinstance(op, (CreateModel, AddIndex, AddConstraint)), op
        if not isinstance(op, CreateModel):
            assert op.model_name in {"departmentfileshare", "departmentfileshareevent"}


@pytest.mark.django_db
def test_share_constraints(w):
    common = {"file": w.row, "file_name": "x", "department_id": w.dep.id,
              "created_by_user_id": 1, "expires_at": timezone.now()}
    with pytest.raises(IntegrityError), transaction.atomic():
        DepartmentFileShare.objects.create(kind="user", **common)
    with pytest.raises(IntegrityError), transaction.atomic():
        DepartmentFileShare.objects.create(kind="link", audience="members", **common)
    with pytest.raises(IntegrityError), transaction.atomic():
        DepartmentFileShare.objects.create(kind="nope", user_id=1, **common)


# ── выдача сотруднику ───────────────────────────────────────────────────

@pytest.mark.django_db
def test_share_with_user_creates_share_and_notifies(w, notify_calls):
    resp = share_users(w, "author", [w.uid("recipient")], days=7)

    assert resp.status_code == 201, resp.content
    body = resp.json()
    assert body["notified"] == [w.uid("recipient")]
    (share,) = DepartmentFileShare.objects.all()
    assert (share.kind, share.user_id, share.file_id) == ("user", w.uid("recipient"), w.row.id)
    assert approx_days(share.expires_at, 7)
    assert [e.action for e in _events(share=share)] == ["created"]
    assert len(notify_calls) == 1
    call = notify_calls[0]
    assert call["event"] == "hr.file_shared"
    assert call["recipients"] == [w.uid("recipient")]
    assert call["url"] == f"/files?tab=shared&file={w.row.id}"
    assert call["company_slug"] == w.slug
    assert call["target_type"] == "hr_department_file"
    assert "Отчёт.pdf" in call["title"]
    # Колокольчик ставит имя автора перед заголовком сам (actor_id), поэтому
    # в заголовке его нет — иначе «Виктор Ким Виктор Ким поделился…».
    assert call["title"].startswith("Вам открыли доступ к файлу")
    assert call["actor_id"] == w.uid("author")
    (out,) = body["shares"]
    assert "token" not in out and "token_hash" not in out


@pytest.mark.django_db
def test_repeat_share_extends_and_never_shortens(w, notify_calls):
    b = w.uid("recipient")
    assert share_users(w, "author", [b], days=7).status_code == 201
    assert share_users(w, "author", [b], days=30).status_code == 201

    (share,) = DepartmentFileShare.objects.all()
    assert approx_days(share.expires_at, 30)
    assert [e.action for e in _events(share=share)] == ["created", "extended"]
    assert len(notify_calls) == 1

    assert share_users(w, "colleague", [b], days=7).status_code == 201
    share.refresh_from_db()
    assert approx_days(share.expires_at, 30)
    assert share.created_by_user_id == w.uid("author")
    last = _events(share=share)[-1]
    assert (last.action, last.actor_user_id) == ("extended", w.uid("colleague"))

    assert share_users(w, "colleague", [b], days=90).status_code == 201
    share.refresh_from_db()
    assert approx_days(share.expires_at, 90)
    assert share.created_by_user_id == w.uid("author")
    assert DepartmentFileShare.objects.count() == 1
    assert len(notify_calls) == 1


@pytest.mark.django_db
def test_share_rejects_self_outsiders_and_bad_sizes(w):
    resp = share_users(w, "author", [w.uid("author")])
    assert resp.status_code == 422
    assert resp.json()["detail"] == "Нельзя поделиться с собой"

    stranger = make_user("stranger")
    no_login = make_user("no-login")
    w.add_member(no_login, login_allowed=False)
    disabled = make_user("disabled", status=UserStatus.SUSPENDED)
    w.add_member(disabled)
    for c in (stranger, no_login, disabled):
        resp = share_users(w, "author", [c.id])
        assert resp.status_code == 422, resp.content
        assert str(c.id) in resp.json()["detail"]

    assert share_users(w, "author", []).status_code == 422
    assert share_users(w, "author", list(range(10_000, 10_051))).status_code == 422
    assert DepartmentFileShare.objects.count() == 0
    assert DepartmentFileShareEvent.objects.count() == 0


def _members(w: World, n: int, prefix: str) -> list[int]:
    ids = []
    for i in range(n):
        user = make_user(f"{prefix}{i}")
        w.add_member(user)
        ids.append(user.id)
    return ids


def _count_post(w: World, who: str, ids, file_id) -> tuple[int, int]:
    with CaptureQueriesContext(connection) as ctx:
        resp = share_users(w, who, ids, file_id=file_id)
    return resp.status_code, len(ctx.captured_queries)


@pytest.mark.django_db
@pytest.mark.parametrize("case", ["refused", "new", "extend", "mixed"])
def test_share_query_count_constant(w, case):
    pool = _members(w, 52, "p")
    small_file = make_file(w.storage, w.dep, "small.pdf")
    large_file = make_file(w.storage, w.dep, "large.pdf")
    # Прогрев: кэш ServiceStatus, реестра компаний и ролей (G-11).
    warm = make_file(w.storage, w.dep, "warm.pdf")
    share_users(w, "author", [pool[51]], file_id=warm.id)

    if case == "refused":
        small, large = [999_999], pool[:49] + [999_999]
    elif case == "new":
        small, large = pool[:1], pool[:50]
    elif case == "extend":
        small, large = pool[:1], pool[:50]
        share_users(w, "author", small, file_id=small_file.id)
        share_users(w, "author", large, file_id=large_file.id)
    else:
        small, large = pool[:2], pool[:50]
        share_users(w, "author", pool[:1], file_id=small_file.id)
        share_users(w, "author", pool[:25], file_id=large_file.id)

    status_small, n_small = _count_post(w, "author", small, small_file.id)
    status_large, n_large = _count_post(w, "author", large, large_file.id)
    assert status_small == status_large == (422 if case == "refused" else 201)
    assert n_small == n_large


@pytest.mark.django_db
def test_share_expiry_bounds(w):
    b = w.uid("recipient")
    assert share_users(w, "author", [b], days=0).status_code == 422
    assert share_users(w, "author", [b], days=91).status_code == 422
    assert share_users(w, "author", [b]).status_code == 201
    assert approx_days(DepartmentFileShare.objects.get().expires_at, 7)


@pytest.mark.django_db
def test_share_survives_disabled_notifications(w, monkeypatch):
    monkeypatch.setattr("apps.notifications.interface.notify", REAL_NOTIFY)
    ServiceStatus.objects.update_or_create(app_label="notifications",
                                           defaults={"enabled": False})

    resp = share_users(w, "author", [w.uid("recipient")])

    assert resp.status_code == 201, resp.content
    assert DepartmentFileShare.objects.filter(user_id=w.uid("recipient")).exists()


@pytest.mark.django_db
def test_share_forbidden_for_other_department_and_recipient(w):
    resp = share_users(w, "outsider", [w.uid("colleague")])
    assert resp.status_code == 403
    assert resp.json() == {"detail": "Department access denied"}

    assert share_users(w, "author", [w.uid("recipient")]).status_code == 201
    resp = share_users(w, "recipient", [w.uid("outsider")])
    assert resp.status_code == 403
    resp = create_link(w, "recipient")
    assert resp.status_code == 403


@pytest.mark.django_db
@pytest.mark.parametrize("status", [EmployeeStatus.TERMINATED, EmployeeStatus.SUSPENDED,
                                    EmployeeStatus.PENDING])
def test_terminated_employee_cannot_share(w, status):
    Employee.objects.filter(pk=w.employees["author"].pk).update(status=status)

    for resp in (
        share_users(w, "author", [w.uid("recipient")]),
        create_link(w, "author", audience="anyone", confirm=True),
        Client().get(f"{BASE}/department-files/share-recipients?q=ив", **w.h("author")),
    ):
        assert resp.status_code == 403, resp.content
        assert resp.json()["detail"] == share_svc.CANNOT_SHARE
    assert DepartmentFileShare.objects.count() == 0
    assert DepartmentFileShareEvent.objects.count() == 0

    card = Client().get(f"{BASE}/department-files/{w.row.id}", **w.h("author")).json()
    assert card["can_share"] is False
    assert card["can_edit"] is True
    resp = Client().get(f"{BASE}/department-files/{w.row.id}/link", **w.h("author"))
    assert resp.status_code == 200

    assert share_users(w, "admin", [w.uid("recipient")]).status_code == 201


@pytest.mark.django_db
def test_share_locks_file_row_first(w):
    with CaptureQueriesContext(connection) as ctx:
        resp = share_users(w, "author", [w.uid("recipient")])
    assert resp.status_code == 201
    sqls = [q["sql"] for q in ctx.captured_queries]

    def first(pred):
        return next(i for i, s in enumerate(sqls) if pred(s))

    lock = first(lambda s: 'FROM "hr_departmentfile"' in s and "FOR UPDATE" in s)
    select_shares = first(lambda s: s.lstrip().startswith("SELECT")
                          and 'FROM "hr_departmentfileshare"' in s)
    insert_shares = first(lambda s: 'INSERT INTO "hr_departmentfileshare"' in s)
    assert lock < select_shares
    assert lock < insert_shares

    assert share_users(w, "author", [w.uid("recipient")]).status_code == 201
    (share,) = DepartmentFileShare.objects.filter(revoked_at__isnull=True)
    assert [e.action for e in _events(share=share)] == ["created", "extended"]
    resp = Client().get(f"{BASE}/department-files/{w.row.id}/link", **w.h("recipient"))
    assert resp.status_code == 200
    share.refresh_from_db()
    assert share.download_count == 1


# ── получатель и карточка ───────────────────────────────────────────────

@pytest.mark.django_db
def test_shared_with_me_lists_active_user_shares(w):
    share_users(w, "author", [w.uid("recipient")])

    resp = Client().get(f"{BASE}/department-files/shared-with-me", **w.h("recipient"))

    assert resp.status_code == 200
    (item,) = resp.json()
    assert set(item) == {"share_id", "file", "department_name", "shared_by_name", "expires_at"}
    assert item["share_id"] == DepartmentFileShare.objects.get().id
    assert item["file"]["id"] == w.row.id
    assert item["file"]["extension"] == "pdf"
    assert item["file"]["mime_type"] == "application/pdf"
    assert item["department_name"] == "ИТ"
    assert "Анна" in item["shared_by_name"]
    assert approx_days(item["expires_at"], 7)
    # Автору и коллегам «Мне поделились» пусто.
    assert Client().get(f"{BASE}/department-files/shared-with-me",
                        **w.h("author")).json() == []


@pytest.mark.django_db
def test_recipient_link_logs_opened_and_counts(w):
    share_users(w, "author", [w.uid("recipient")])
    url = f"{BASE}/department-files/{w.row.id}/link"

    assert Client().get(url, **w.h("recipient")).status_code == 200
    share = DepartmentFileShare.objects.get()
    opened = _events(share=share, action="opened")
    assert [(e.actor_user_id, e.reason) for e in opened] == [(w.uid("recipient"), "inline")]
    assert share.download_count == 1

    resp = Client().get(url + "?mode=attachment", **w.h("recipient"))
    assert resp.status_code == 200
    assert "dl=1" in resp.json()["url"]
    share.refresh_from_db()
    assert share.download_count == 2
    # Сотрудникам отдела открытия не журналируются.
    Client().get(url, **w.h("colleague"))
    assert len(_events(action="opened")) == 2


@pytest.mark.django_db
def test_detail_contract_for_recipient_and_member(w):
    share_users(w, "author", [w.uid("recipient")])
    share_users(w, "colleague", [w.uid("outsider")])
    url = f"{BASE}/department-files/{w.row.id}"

    body = Client().get(url, **w.h("recipient")).json()
    assert (body["can_edit"], body["can_share"], body["shares"]) == (False, False, [])
    assert Client().patch(url, data={"description": "x"}, content_type="application/json",
                          **w.h("recipient")).status_code == 403
    assert Client().delete(url, **w.h("recipient")).status_code == 403

    body = Client().get(url, **w.h("author")).json()
    assert (body["can_edit"], body["can_share"]) == (True, True)
    revoke = {s["user_id"]: s["can_revoke"] for s in body["shares"]}
    assert revoke == {w.uid("recipient"): True, w.uid("outsider"): False}
    for s in body["shares"]:
        assert "token" not in s and "token_hash" not in s
    names = {s["user_id"]: s["user_name"] for s in body["shares"]}
    assert "Борис" in names[w.uid("recipient")]

    body = Client().get(url, **w.h("admin")).json()
    assert (body["can_edit"], body["can_share"]) == (True, True)
    assert all(s["can_revoke"] for s in body["shares"])

    listing = Client().get(f"{BASE}/department-files/?folder={w.dep.id}", **w.h("author")).json()
    assert all("can_share" not in item for item in listing)


@pytest.mark.django_db
@pytest.mark.parametrize("how", ["revoked", "expired_by_patch", "expired_by_update"])
def test_revoked_and_expired_share_closes_access(w, monkeypatch, how):
    share_users(w, "author", [w.uid("recipient")])
    share = DepartmentFileShare.objects.get()
    if how == "revoked":
        assert Client().delete(f"{BASE}/department-file-shares/{share.id}",
                               **w.h("author")).status_code == 204
    elif how == "expired_by_update":
        DepartmentFileShare.objects.filter(pk=share.pk).update(
            expires_at=timezone.now() - datetime.timedelta(minutes=1))
    else:
        later = timezone.now() + datetime.timedelta(days=8)
        monkeypatch.setattr("django.utils.timezone.now", lambda: later)

    assert Client().get(f"{BASE}/department-files/shared-with-me",
                        **w.h("recipient")).json() == []
    for url in (f"{BASE}/department-files/{w.row.id}/link", f"{BASE}/department-files/{w.row.id}"):
        resp = Client().get(url, **w.h("recipient"))
        assert resp.status_code == 403
        assert resp.json() == {"detail": "Department access denied"}


@pytest.mark.django_db
def test_deleted_file_share_404(w):
    share_users(w, "author", [w.uid("recipient")])
    assert Client().delete(f"{BASE}/department-files/{w.row.id}",
                           **w.h("author")).status_code == 204

    assert Client().get(f"{BASE}/department-files/shared-with-me",
                        **w.h("recipient")).json() == []
    resp = Client().get(f"{BASE}/department-files/{w.row.id}/link", **w.h("recipient"))
    assert resp.status_code == 404
    assert resp.json() == {"detail": "Department file not found"}


@pytest.mark.django_db
def test_inactive_department_share_404(w):
    share_users(w, "author", [w.uid("recipient")])
    Department.objects.filter(pk=w.dep.pk).update(is_active=False)

    assert Client().get(f"{BASE}/department-files/shared-with-me",
                        **w.h("recipient")).json() == []
    for url in (f"{BASE}/department-files/{w.row.id}/link", f"{BASE}/department-files/{w.row.id}"):
        resp = Client().get(url, **w.h("recipient"))
        assert resp.status_code == 404
        assert resp.json() == {"detail": "Department not found"}
    assert _events(action="opened") == []


# ── права на список и отзыв ─────────────────────────────────────────────

def _make_actor(w: World, role: str) -> str:
    """Заводит вызывающего нужной роли таблицы п.7 и отдаёт его ключ в ``w``."""
    if role in ("colleague", "recipient", "outsider", "admin"):
        return role
    if role == "author_without_folder":
        Employee.objects.filter(pk=w.employees["author"].pk).update(department=w.other)
        return "author"
    if role in ("head_outside", "terminated_head", "deleted_head"):
        status = EmployeeStatus.TERMINATED if role == "terminated_head" else EmployeeStatus.ACTIVE
        w.add(role, w.other, status=status, is_deleted=role == "deleted_head")
        Department.objects.filter(pk=w.dep.pk).update(manager=w.employees[role])
        return role
    if role == "hr_company":
        user = w.add(role, w.other)
        hr_role(w, user, scope_kind=ScopeKind.COMPANY)
        return role
    if role == "hr_this_department":
        user = w.add(role, None)
        hr_role(w, user, scope_kind=ScopeKind.DEPARTMENT, scope_id=w.dep.id)
        return role
    if role == "hr_other_department":
        user = w.add(role, None)
        hr_role(w, user, scope_kind=ScopeKind.DEPARTMENT, scope_id=w.other.id)
        return role
    raise AssertionError(role)


LIST_OK = ["colleague", "head_outside", "hr_company", "hr_this_department", "admin"]
LIST_DENIED = ["author_without_folder", "recipient", "outsider", "terminated_head",
               "deleted_head", "hr_other_department"]


@pytest.mark.django_db
@pytest.mark.parametrize("role", LIST_OK + LIST_DENIED)
def test_list_shares_permissions_table(w, role):
    share_users(w, "author", [w.uid("recipient")])
    who = _make_actor(w, role)

    resp = Client().get(f"{BASE}/department-files/{w.row.id}/shares", **w.h(who))

    if role in LIST_DENIED:
        assert resp.status_code == 403, resp.content
        assert resp.json() == {"detail": "Department access denied"}
        return
    assert resp.status_code == 200, resp.content
    (row,) = resp.json()
    assert "token" not in row and "token_hash" not in row
    assert row["can_revoke"] is (role != "colleague")


@pytest.mark.django_db
def test_list_shares_author_with_folder_can_revoke(w):
    share_users(w, "author", [w.uid("recipient")])
    (row,) = Client().get(f"{BASE}/department-files/{w.row.id}/shares", **w.h("author")).json()
    assert row["can_revoke"] is True


@pytest.mark.django_db
def test_revoke_by_author_once(w):
    share_users(w, "author", [w.uid("recipient")])
    share = DepartmentFileShare.objects.get()
    url = f"{BASE}/department-file-shares/{share.id}"

    assert Client().delete(url, **w.h("author")).status_code == 204
    share.refresh_from_db()
    assert share.revoked_at is not None
    assert share.revoked_by_user_id == w.uid("author")
    assert Client().delete(url, **w.h("author")).status_code == 204
    assert len(_events(share=share, action="revoked")) == 1


REVOKE_OK = ["head_outside", "hr_company", "author_without_folder", "admin"]
REVOKE_404 = ["recipient", "outsider", "terminated_head", "deleted_head", "hr_other_department"]


@pytest.mark.django_db
@pytest.mark.parametrize("role", REVOKE_OK + ["colleague"] + REVOKE_404)
def test_revoke_permissions_table(w, role):
    share_users(w, "author", [w.uid("recipient")])
    share = DepartmentFileShare.objects.get()
    who = _make_actor(w, role)

    resp = Client().delete(f"{BASE}/department-file-shares/{share.id}", **w.h(who))

    if role in REVOKE_OK:
        assert resp.status_code == 204, resp.content
        assert len(_events(share=share, action="revoked")) == 1
        return
    if role == "colleague":
        assert resp.status_code == 403
        assert resp.json()["detail"] == share_svc.CANNOT_REVOKE
    else:
        assert resp.status_code == 404, resp.content
        missing = Client().delete(f"{BASE}/department-file-shares/999999", **w.h(who))
        assert resp.content == missing.content
        assert resp.json() == {"detail": "Share not found"}
    assert _events(share=share, action="revoked") == []
    share.refresh_from_db()
    assert share.revoked_at is None


@pytest.mark.django_db
@pytest.mark.parametrize("how", ["deleted_file", "inactive_department"])
def test_revoke_deleted_file_and_inactive_department(w, how):
    share_users(w, "author", [w.uid("recipient")])
    share = DepartmentFileShare.objects.get()
    if how == "deleted_file":
        DepartmentFile.objects.filter(pk=w.row.pk).delete()
    else:
        Department.objects.filter(pk=w.dep.pk).update(is_active=False)

    resp = Client().delete(f"{BASE}/department-file-shares/{share.id}", **w.h("author"))

    assert resp.status_code == 204
    assert len(_events(share=share, action="revoked")) == 1


@pytest.mark.django_db
def test_issued_shares_list(w):
    url = f"{BASE}/department-file-shares"
    second = make_file(w.storage, w.other, "Чужой.pdf")
    share_users(w, "author", [w.uid("recipient")])
    # Выдача автора в другом отделе (он там тогда работал).
    DepartmentFileShare.objects.create(
        file=second, file_name=second.name, department_id=w.other.id, kind="user",
        user_id=w.uid("colleague"), created_by_user_id=w.uid("author"), created_by_name="Анна",
        expires_at=timezone.now() + datetime.timedelta(days=3))
    expired = DepartmentFileShare.objects.create(
        file=w.row, file_name=w.row.name, department_id=w.dep.id, kind="user",
        user_id=w.uid("outsider"), created_by_user_id=w.uid("author"), created_by_name="Анна",
        expires_at=timezone.now() - datetime.timedelta(days=1))
    _make_actor(w, "author_without_folder")

    rows = Client().get(f"{url}?created_by=me", **w.h("author")).json()
    assert {r["file_id"] for r in rows} == {w.row.id, second.id}
    assert expired.id not in {r["id"] for r in rows}
    assert all(r["can_revoke"] is True and r["file_name"] for r in rows)
    assert all("token" not in r and "token_hash" not in r for r in rows)
    own = next(r for r in rows if r["file_id"] == w.row.id)
    assert Client().delete(f"{url}/{own['id']}", **w.h("author")).status_code == 204
    assert own["id"] not in {r["id"] for r in
                             Client().get(f"{url}?created_by=me", **w.h("author")).json()}

    share_users(w, "colleague", [w.uid("recipient")])
    for role in ("head_outside", "hr_company"):
        who = _make_actor(w, role)
        resp = Client().get(f"{url}?department_id={w.dep.id}", **w.h(who))
        assert resp.status_code == 200, resp.content
        rows = resp.json()
        assert rows and {r["file_id"] for r in rows} == {w.row.id}
        assert all(r["can_revoke"] for r in rows)

    for role in ("outsider", "terminated_head"):
        who = _make_actor(w, role)
        resp = Client().get(f"{url}?department_id={w.dep.id}", **w.h(who))
        assert resp.status_code == 403

    for query in ("", f"?created_by=me&department_id={w.dep.id}", "?created_by=other",
                  "?department_id=abc"):
        assert Client().get(url + query, **w.h("colleague")).status_code == 422, query
    assert Client().get(f"{url}?department_id=999999", **w.h("colleague")).status_code == 404


@pytest.mark.django_db
def test_issued_shares_query_count(w):
    url = f"{BASE}/department-file-shares?department_id={w.dep.id}"
    pool = _members(w, 20, "q")
    share_users(w, "author", pool[:1])
    Client().get(url, **w.h("colleague"))  # прогрев

    with CaptureQueriesContext(connection) as one:
        assert len(Client().get(url, **w.h("colleague")).json()) == 1
    share_users(w, "author", pool[1:20])
    with CaptureQueriesContext(connection) as twenty:
        assert len(Client().get(url, **w.h("colleague")).json()) == 20
    assert len(one.captured_queries) == len(twenty.captured_queries)


# ── поиск получателей ───────────────────────────────────────────────────

@pytest.mark.django_db
def test_share_recipients_search(w):
    url = f"{BASE}/department-files/share-recipients"
    w.add("ivanova", None, first="Ирина", last="Иванова")
    w.add("petrov", None, first="Пётр", last="Петров")
    mail = make_user("someone", first="Сергей", last="Сидоров")
    User.objects.filter(pk=mail.pk).update(email="IVAN.mail@htq.test")
    w.add_member(mail)
    hidden = make_user("ivan-no-login", first="Иван", last="Скрытов")
    w.add_member(hidden, login_allowed=False)
    make_user("ivan-stranger", first="Иван", last="Чужой")

    assert Client().get(f"{url}?q=и", **w.h("author")).status_code == 422
    assert Client().get(f"{url}?q=иван&limit=21", **w.h("author")).status_code == 422

    rows = Client().get(f"{url}?q=ИВАН", **w.h("author")).json()
    ids = {r["user_id"] for r in rows}
    assert w.uid("ivanova") in ids
    assert hidden.id not in ids and w.uid("petrov") not in ids
    assert all(set(r) == {"user_id", "name", "email"} for r in rows)
    by_mail = Client().get(f"{url}?q=ivan.MAIL", **w.h("author")).json()
    assert [r["user_id"] for r in by_mail] == [mail.id]

    by_login = Client().get(f"{url}?q=petrov", **w.h("author")).json()
    assert [r["user_id"] for r in by_login] == [w.uid("petrov")]
    assert Client().get(f"{url}?q=анна", **w.h("author")).json() == []  # без себя
    assert len(Client().get(f"{url}?q=htq.test&limit=2", **w.h("author")).json()) == 2

    resp = Client().get(f"{url}?q=иван", **w.h("admin"))
    assert resp.status_code == 200
    no_dep = w.add("nodep", None)
    assert no_dep
    assert Client().get(f"{url}?q=иван", **w.h("nodep")).status_code == 403


@pytest.mark.django_db
def test_share_recipients_not_lost_and_constant_queries(w, monkeypatch):
    url = f"{BASE}/department-files/share-recipients?q=иван"
    User.objects.bulk_create([
        User(username=f"ivanov-out-{i}", email=f"ivanov-out-{i}@htq.test", password="x",
             status=UserStatus.ACTIVE, first_name="Иван", last_name=f"Иванов{i}")
        for i in range(600)
    ])
    inside = [w.add(f"ivanova-in-{i}", None, first="Ирина", last=f"Иванова{i}").id
              for i in range(3)]

    rows = Client().get(url, **w.h("author")).json()
    assert {r["user_id"] for r in rows} == set(inside)

    with CaptureQueriesContext(connection) as few:
        Client().get(url, **w.h("author"))
    for i in range(27):
        w.add(f"filler-{i}", None)
    with CaptureQueriesContext(connection) as many:
        Client().get(url, **w.h("author"))
    assert len(few.captured_queries) == len(many.captured_queries)

    from apps.companies.services import membership_service
    from apps.users import interface as users_interface

    counts = {"interface": 0, "membership": 0}
    original = users_interface.get_users_brief

    def counting(key):
        def wrapper(*args, **kwargs):
            counts[key] += 1
            return original(*args, **kwargs)
        return wrapper

    monkeypatch.setattr("apps.users.interface.get_users_brief", counting("interface"))
    monkeypatch.setattr("apps.companies.services.membership_service.get_users_brief",
                        counting("membership"))
    assert Client().get(url, **w.h("author")).status_code == 200
    assert counts["interface"] + counts["membership"] == 1
    assert counts["interface"] == 0
    assert membership_service.get_users_brief is not original

    source = inspect.getsource(share_svc)
    assert "get_users_brief" not in source
    assert "from apps.notifications.interface import" not in source
    assert "from apps.companies.interface import" not in source


# ── IP и user-agent ─────────────────────────────────────────────────────

AUDIT_HEADERS = {"HTTP_X_REAL_IP": "10.1.2.3", "HTTP_X_FORWARDED_FOR": "6.6.6.6",
                 "HTTP_USER_AGENT": "pytest-UA/1"}
NO_REAL_IP = {"HTTP_X_FORWARDED_FOR": "6.6.6.6", "HTTP_USER_AGENT": "pytest-UA/1"}


def _do_path(w: World, path: str, extra: dict) -> None:
    """Выполнить действие ``path`` с заголовками ``extra`` (подготовка — без них)."""
    b = w.uid("recipient")
    if path == "created_user":
        assert share_users(w, "author", [b], **extra).status_code == 201
    elif path == "created_link":
        assert create_link(w, "author", **extra).status_code == 201
    elif path == "extended":
        share_users(w, "author", [b])
        assert share_users(w, "author", [b], **extra).status_code == 201
    elif path == "opened_recipient":
        share_users(w, "author", [b])
        assert Client().get(f"{BASE}/department-files/{w.row.id}/link",
                            **w.h("recipient", **extra)).status_code == 200
    elif path in ("opened_jwt", "opened_anon", "denied"):
        token = create_link(w, "author", audience="anyone", confirm=True).json()["token"]
        if path == "opened_jwt":
            resp = Client().get(f"{BASE}/shared-files/{token}", **w.h("recipient", **extra))
            assert resp.status_code == 200
        else:
            if path == "denied":
                share = DepartmentFileShare.objects.get(kind="link")
                Client().delete(f"{BASE}/department-file-shares/{share.id}", **w.h("author"))
            resp = w.anon(**extra).get(f"{BASE}/public/files/{token}")
            assert resp.status_code == (200 if path == "opened_anon" else 404)
    elif path == "revoked":
        share_users(w, "author", [b])
        share = DepartmentFileShare.objects.get()
        assert Client().delete(f"{BASE}/department-file-shares/{share.id}",
                               **w.h("author", **extra)).status_code == 204
    else:
        raise AssertionError(path)


PATH_ACTION = {"created_user": "created", "created_link": "created", "extended": "extended",
               "opened_recipient": "opened", "opened_jwt": "opened", "opened_anon": "opened",
               "denied": "denied", "revoked": "revoked"}


@pytest.mark.django_db
@pytest.mark.parametrize("real_ip", [True, False], ids=["x_real_ip", "remote_addr"])
@pytest.mark.parametrize("path", list(PATH_ACTION))
def test_events_record_real_ip_and_user_agent(w, path, real_ip):
    _do_path(w, path, AUDIT_HEADERS if real_ip else NO_REAL_IP)

    event = DepartmentFileShareEvent.objects.filter(action=PATH_ACTION[path]).latest("id")
    assert event.ip == ("10.1.2.3" if real_ip else "127.0.0.1")
    assert event.user_agent == "pytest-UA/1"


@pytest.mark.django_db
def test_long_user_agent_truncated(w):
    share_users(w, "author", [w.uid("recipient")], HTTP_USER_AGENT="u" * 2000)
    assert len(DepartmentFileShareEvent.objects.get().user_agent) == 1024


@pytest.mark.django_db
def test_code_call_without_audit_writes_nulls(w):
    token = decode_token(issue_token_pair(w.users["author"], company_slug=w.slug)["access"])
    share_svc.share_with_users(token, w.row.id, user_ids=[w.uid("recipient")])
    event = DepartmentFileShareEvent.objects.get()
    assert event.ip is None and event.user_agent is None


# ── без контекста компании ──────────────────────────────────────────────

def _no_company_calls(w: World, headers: dict, share_id: int, raw_token: str):
    file_url = f"{BASE}/department-files/{w.row.id}/shares"
    return {
        "share_user": lambda: Client().post(
            file_url, data={"kind": "user", "user_ids": [w.uid("outsider")]},
            content_type="application/json", **headers),
        "share_link": lambda: Client().post(
            file_url, data={"kind": "link", "audience": "members"},
            content_type="application/json", **headers),
        "recipients": lambda: Client().get(
            f"{BASE}/department-files/share-recipients?q=ив", **headers),
        "list_shares": lambda: Client().get(file_url, **headers),
        "issued": lambda: Client().get(f"{BASE}/department-file-shares?created_by=me", **headers),
        "shared_with_me": lambda: Client().get(f"{BASE}/department-files/shared-with-me",
                                               **headers),
        "revoke": lambda: Client().delete(f"{BASE}/department-file-shares/{share_id}",
                                          **headers),
        "shared_file": lambda: Client().get(f"{BASE}/shared-files/{raw_token}", **headers),
        "public_file": lambda: Client().get(f"{BASE}/public/files/{raw_token}"),
    }


@pytest.mark.django_db
@pytest.mark.parametrize("call", ["share_user", "share_link", "recipients", "list_shares",
                                  "issued", "shared_with_me", "revoke", "shared_file",
                                  "public_file"])
def test_no_company_context_answers_before_hr_queries(w, notify_calls, caplog, call):
    share_users(w, "author", [w.uid("recipient")])
    share = DepartmentFileShare.objects.get()
    raw = create_link(w, "author", audience="anyone", confirm=True).json()["token"]
    notify_calls.clear()
    headers = auth(w.users["author"], None)
    calls = _no_company_calls(w, headers, share.id, raw)
    calls["shared_with_me"]()  # прогрев кэша ServiceStatus (G-11)
    before = (DepartmentFileShare.objects.count(), DepartmentFileShareEvent.objects.count())

    with caplog.at_level(logging.WARNING), CaptureQueriesContext(connection) as ctx:
        resp = calls[call]()

    if call in ("shared_file", "public_file"):
        assert resp.status_code == 404
        assert resp.json() == {"detail": "Link not found"}
        assert resp["Cache-Control"] == "no-store"
        assert resp["X-Robots-Tag"] == "noindex, nofollow"
        assert resp["Referrer-Policy"] == "no-referrer"
    else:
        assert resp.status_code == 403, resp.content
        assert resp.json() == NO_COMPANY
    assert [q["sql"] for q in ctx.captured_queries if '"hr_' in q["sql"]] == []
    assert (DepartmentFileShare.objects.count(), DepartmentFileShareEvent.objects.count()) == before
    assert notify_calls == []
    assert "share_link_denied" not in caplog.text
    share.refresh_from_db()
    assert share.revoked_at is None


@pytest.mark.django_db
def test_no_company_control_pair_with_company(w):
    share_users(w, "author", [w.uid("recipient")])
    share = DepartmentFileShare.objects.get()
    raw = create_link(w, "author", audience="anyone", confirm=True).json()["token"]
    calls = _no_company_calls(w, w.h("author"), share.id, raw)
    assert calls["share_user"]().status_code == 201
    assert calls["shared_file"]().status_code == 200
    assert calls["revoke"]().status_code == 204


# ── сторожа и удаление ──────────────────────────────────────────────────

def test_registry_and_notification_group():
    from apps.access.self_service import SELF_SERVICE
    from apps.notifications.services.groups import group_of

    keys = ["department_file_share_recipients", "department_files_shared_with_me",
            "_list_file_shares", "_create_file_share", "department_file_shares_list",
            "department_file_share_revoke", "shared_file_by_token"]
    for key in keys:
        assert SELF_SERVICE["hr"][key] == "scoped", key
    assert "department_file_shares" not in SELF_SERVICE["hr"]
    assert "public_shared_file" not in SELF_SERVICE["hr"]
    assert group_of("hr.file_shared", "hr_department_file") == "hr"


@pytest.mark.django_db
def test_file_delete_keeps_shares_and_events(w):
    share_users(w, "author", [w.uid("recipient")])
    create_link(w, "author")

    assert Client().delete(f"{BASE}/department-files/{w.row.id}",
                           **w.h("author")).status_code == 204

    shares = list(DepartmentFileShare.objects.all())
    assert len(shares) == 2
    assert all(s.file_id is None and s.file_name == "Отчёт.pdf" for s in shares)
    assert DepartmentFileShareEvent.objects.count() == 2
