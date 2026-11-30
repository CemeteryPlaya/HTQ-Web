"""«Поделиться» файлом отдела — доступ сотруднику и ссылка (волна 2, R2.3а,
спека §2.3 п.2а–13).

Два вида доступа к одному файлу на чтение:

* ``user`` — конкретному коллеге из компании (член со входом и действующей
  учёткой); повторная выдача продлевает доступ, срок только растёт;
* ``link`` — ссылка ``/s/f/<token>`` «только сотрудникам» (``members``,
  открывается по JWT) или «любому» (``anyone``, ещё и анонимно). В базе —
  только SHA-256 токена, сырой отдаётся один раз в ответе создания (G-18).

Каждая выдача, открытие, отказ и отзыв — событие журнала
``DepartmentFileShareEvent`` с IP (``X-Real-IP``, без ``X-Forwarded-For``) и
user-agent из ``audit`` ручки (``audit_from_request``). Отказы по ссылке
снаружи неотличимы — один 404 (G-19); различие видно в журнале (``reason``)
и в логе ``share_link_denied`` — его считает правило
``htqweb-share-link-probing``.

Соседи — только через их ``interface`` и только МОДУЛЕМ:
``notifications_interface.notify(...)``, ``companies_interface.login_members``.
Импорт функции по имени в пространство этого модуля не годится: подмена
``apps.notifications.interface.notify`` в тесте его бы не перехватила, и проверка «уведомление не ушло» прошла бы вхолостую.

«Сейчас» — ``timezone.now()`` из Python, вызванный через атрибут модуля
(спека §2.3 п.1), а не ``Now()`` базы.

Циклический импорт: этот модуль импортирует ``department_file_service`` на
уровне модуля, а тот этот — только внутри функций.
"""
from __future__ import annotations

import datetime
import hashlib
import logging
import secrets

from django.conf import settings
from django.db import transaction
from django.db.models import F, Q
from django.utils import timezone

from apps.access import interface as access_interface
from apps.companies import interface as companies_interface
from apps.core.services import ServiceDisabled
from apps.hr.models import (
    Department,
    DepartmentFile,
    DepartmentFileShare,
    DepartmentFileShareAction,
    DepartmentFileShareAudience,
    DepartmentFileShareEvent,
    DepartmentFileShareKind,
    EmployeeStatus,
)
from apps.hr.rbac import NodeAccess
from apps.notifications import interface as notifications_interface
from htqweb import ratelimit
from htqweb.fallback import fallback

from . import department_file_service as dfs

logger = logging.getLogger(__name__)

DEFAULT_DAYS = 7
MIN_DAYS = 1
MAX_DAYS = 90
MAX_RECIPIENTS = 50
ISSUED_LIMIT = 500
RECIPIENTS_DEFAULT_LIMIT = 10
RECIPIENTS_MAX_LIMIT = 20
OPEN_WINDOW_SECONDS = 3600

CANNOT_SHARE = "Делиться файлами может только действующий сотрудник отдела"
CANNOT_REVOKE = "Отозвать может автор, глава отдела или кадровая служба"
SELF_SHARE = "Нельзя поделиться с собой"
CONFIRM_EXTERNAL = "Подтвердите, что файл станет доступен вне компании"


class ShareInvalid(Exception):
    """422 с текстом ``detail``."""

    def __init__(self, detail: str) -> None:
        self.detail = detail
        super().__init__(detail)


class ShareForbidden(Exception):
    """403 с текстом ``detail``."""

    def __init__(self, detail: str) -> None:
        self.detail = detail
        super().__init__(detail)


class ShareNotFound(Exception):
    """404 ``Share not found`` — и на чужой ``share_id`` (перебор не
    подтверждает существование строки)."""


class LinkNotFound(Exception):
    """404 ``Link not found`` — один ответ на все отказы по ссылке (G-19)."""


class LinkRateLimited(Exception):
    """429 сверх лимита открытий; ``retry_after`` — секунд до конца окна."""

    def __init__(self, retry_after: int) -> None:
        self.retry_after = retry_after
        super().__init__(retry_after)


# ── журнал: IP и user-agent ─────────────────────────────────────────────

def audit_from_request(request) -> dict:
    """``{"ip", "user_agent"}`` запроса для событий журнала (спека §2.3 п.2а).

    IP — ``X-Real-IP`` (его ставит nginx, затирая присланный клиентом), без
    шлюза — ``REMOTE_ADDR``; ``X-Forwarded-For`` не читается: его подделывает
    любой клиент. Обрезка — по длине столбцов (45 и 1024)."""
    meta = request.META
    ip = (meta.get("HTTP_X_REAL_IP") or "").strip() or (meta.get("REMOTE_ADDR") or "").strip()
    user_agent = meta.get("HTTP_USER_AGENT") or ""
    return {"ip": ip[:45] or None, "user_agent": user_agent[:1024] or None}


def _event(share_id: int, action: str, *, actor_id: int | None, audit: dict | None,
           reason: str | None = None) -> DepartmentFileShareEvent:
    audit = audit or {}
    return DepartmentFileShareEvent(
        share_id=share_id, action=action, actor_user_id=actor_id,
        ip=(audit.get("ip") or None), user_agent=(audit.get("user_agent") or None),
        reason=reason,
    )


# ── кто вправе ──────────────────────────────────────────────────────────

def _active_q(now: datetime.datetime) -> Q:
    return Q(revoked_at__isnull=True, expires_at__gt=now, file__isnull=False)


def assert_can_share(token, department_id: int) -> Department:
    """Выдавать доступ и ссылку вправе тот, кому открыта папка
    (``assert_department_access``, его ошибки и порядок прежние), И
    ``is_elevated`` или действующий сотрудник (``EmployeeStatus.ACTIVE``).
    Уволенный с живой учёткой папку читает, но наружу не выдаёт (п.3)."""
    department = dfs.assert_department_access(token, department_id)
    if token.is_elevated:
        return department
    employee = dfs.employee_for_user(token)
    if employee is None or employee.status != EmployeeStatus.ACTIVE:
        raise ShareForbidden(CANNOT_SHARE)
    return department


def can_share(token, department_id: int) -> bool:
    try:
        assert_can_share(token, department_id)
    except (ShareForbidden, dfs.DepartmentAccessDenied, dfs.DepartmentNotFound):
        return False
    return True


def _is_department_head(token, department_id: int) -> bool:
    """Действующий глава отдела — те же условия, что
    ``hr.interface._departments_with_active_manager``, кроме активности
    отдела: глава неактивного отдела сохраняет список и отзыв."""
    if token.user_id is None:
        return False
    return Department.objects.filter(
        id=department_id, manager__user_id=token.user_id,
        manager__is_deleted=False, manager__status=EmployeeStatus.ACTIVE,
    ).exists()


def _is_hr_service(token, department_id: int) -> bool:
    """Кадровая служба В ОБЛАСТИ своей роли: ``hr:admin`` (агрегат по
    поддереву, область не учитывает) И область роли видит отдел."""
    slug = token.company
    if not slug or token.user_id is None:
        return False
    if access_interface.permission_level(token, "hr", slug) != "admin":
        return False
    return NodeAccess(token=token, company=slug).can_see_department(department_id)


def _privileged(token, department_id: int) -> bool:
    """«Глава, кадровая служба или ``is_elevated``» — таблица спеки §2.3 п.7."""
    if token.is_elevated:
        return True
    return _is_department_head(token, department_id) or _is_hr_service(token, department_id)


def _has_folder(token, department_id: int) -> bool:
    try:
        dfs.assert_department_access(token, department_id)
    except (dfs.DepartmentAccessDenied, dfs.DepartmentNotFound):
        return False
    return True


# ── вывод ───────────────────────────────────────────────────────────────

def _share_out(share: DepartmentFileShare, names: dict[int, str], *, can_revoke: bool) -> dict:
    """Строка доступа наружу: ни ``token``, ни ``token_hash`` в ней нет."""
    return {
        "id": share.id,
        "kind": share.kind,
        "audience": share.audience,
        "user_id": share.user_id,
        "user_name": names.get(share.user_id) if share.user_id is not None else None,
        "created_by_name": share.created_by_name,
        "created_at": share.created_at.isoformat() if share.created_at else None,
        "expires_at": share.expires_at.isoformat(),
        "download_count": share.download_count,
        "can_revoke": can_revoke,
    }


def _names_for(shares) -> dict[int, str]:
    return dfs.user_names({s.user_id for s in shares if s.user_id is not None})


def _days(expires_in_days) -> int:
    if (isinstance(expires_in_days, bool) or not isinstance(expires_in_days, int)
            or not MIN_DAYS <= expires_in_days <= MAX_DAYS):
        raise ShareInvalid(f"Срок доступа — от {MIN_DAYS} до {MAX_DAYS} дней")
    return expires_in_days


def _author_name(token) -> str:
    return dfs._employee_display_name(dfs.employee_for_user(token), token) or ""


# ── выдача сотруднику ───────────────────────────────────────────────────

def share_with_users(token, file_id: int, *, user_ids, expires_in_days: int = DEFAULT_DAYS,
                     audit: dict | None = None) -> dict:
    """Доступ на чтение коллегам: ``{"shares": [...], "notified": [user_id…]}``.

    Уже действующий доступ того же человека к файлу продлевается (событие
    ``extended``, срок — ``max(прежний, новый)``, автор строки прежний,
    повторного уведомления нет), иначе — новая строка (``created``). Вся
    выдача — под ``select_for_update`` строки файла: две одновременные выдачи
    одному человеку не заведут двух действующих строк (уникальности в БД нет,
    она зависит от времени). Запросы не растут с числом получателей."""
    days = _days(expires_in_days)
    ids = list(dict.fromkeys(int(u) for u in (user_ids or [])))
    if not 1 <= len(ids) <= MAX_RECIPIENTS:
        raise ShareInvalid(f"Получателей — от 1 до {MAX_RECIPIENTS}")
    row = dfs._file_row_or_404(file_id)
    assert_can_share(token, row.department_id)
    if token.user_id in ids:
        raise ShareInvalid(SELF_SHARE)
    slug = token.company
    members = {m["user_id"] for m in companies_interface.login_members(slug)} if slug else set()
    outsiders = [uid for uid in ids if uid not in members]
    if outsiders:
        raise ShareInvalid(
            "Эти пользователи не могут открыть файлы на адресе компании: "
            + ", ".join(str(uid) for uid in outsiders)
        )
    author = _author_name(token)
    now = timezone.now()
    new_expires = now + datetime.timedelta(days=days)

    with transaction.atomic():
        try:
            locked = DepartmentFile.objects.select_for_update().get(pk=file_id)
        except DepartmentFile.DoesNotExist as exc:
            raise dfs.DepartmentFileNotFound from exc
        existing: dict[int, DepartmentFileShare] = {}
        for share in (DepartmentFileShare.objects
                      .filter(file_id=file_id, kind=DepartmentFileShareKind.USER,
                              user_id__in=ids, revoked_at__isnull=True, expires_at__gt=now)
                      .order_by("user_id", "-expires_at", "-id")):
            existing.setdefault(share.user_id, share)
        extend_ids = [share.id for share in existing.values()]
        if extend_ids:
            (DepartmentFileShare.objects
             .filter(id__in=extend_ids, expires_at__lt=new_expires)
             .update(expires_at=new_expires))
        for share in existing.values():
            share.expires_at = max(share.expires_at, new_expires)
        new_users = [uid for uid in ids if uid not in existing]
        created = DepartmentFileShare.objects.bulk_create([
            DepartmentFileShare(
                file_id=locked.id, file_name=locked.name, department_id=locked.department_id,
                kind=DepartmentFileShareKind.USER, user_id=uid,
                created_by_user_id=token.user_id, created_by_name=author,
                created_at=now, expires_at=new_expires,
            )
            for uid in new_users
        ])
        DepartmentFileShareEvent.objects.bulk_create(
            [_event(s.id, DepartmentFileShareAction.CREATED, actor_id=token.user_id, audit=audit)
             for s in created]
            + [_event(sid, DepartmentFileShareAction.EXTENDED, actor_id=token.user_id, audit=audit)
               for sid in extend_ids]
        )
        if new_users:
            _notify_shared(token, locked, new_users, author=author, expires_at=new_expires)

    shares = list(created) + list(existing.values())
    names = _names_for(shares)
    privileged = _privileged(token, locked.department_id)
    return {
        "shares": [
            _share_out(s, names, can_revoke=privileged or s.created_by_user_id == token.user_id)
            for s in shares
        ],
        "notified": new_users,
    }


def _notify_shared(token, row: DepartmentFile, recipients: list[int], *, author: str,
                   expires_at: datetime.datetime) -> None:
    """Одно уведомление новым получателям — в транзакции выдачи, без своей
    точки сохранения: ``ServiceDisabled`` поднимает первая строка ``notify``
    до любой записи центра, откатывать нечего. Любое другое исключение уходит
    из ``atomic()`` и откатывает выдачу целиком."""
    until = timezone.localtime(expires_at).strftime("%d.%m.%Y")
    try:
        notifications_interface.notify(
            recipients=recipients, event="hr.file_shared",
            title=f"Вам открыли доступ к файлу «{row.name}»",
            text=f"{author} · доступ до {until}",
            url=f"/files?tab=shared&file={row.id}", company_slug=token.company,
            target_type="hr_department_file", target_id=str(row.id),
            actor_id=token.user_id, deliver=True,
        )
    except ServiceDisabled as exc:
        fallback("hr.file_shares.notify_disabled", None,
                 reason="центр уведомлений выключен — доступ выдан без уведомления",
                 expected=True, exc=exc)


# ── ссылка ──────────────────────────────────────────────────────────────

def _hash(raw_token: str) -> str:
    return hashlib.sha256(raw_token.encode("utf-8")).hexdigest()


def create_link(token, file_id: int, *, audience: str, expires_in_days: int = DEFAULT_DAYS,
                confirm_external: bool | None = False, audit: dict | None = None) -> dict:
    """Ссылка на файл: строка доступа + сырой ``token`` + относительный
    ``path = "/s/f/<token>"``. Абсолютного адреса сервер не строит — его
    собирает фронт из ``window.location.origin`` (спека §2.3 п.6)."""
    days = _days(expires_in_days)
    if audience not in DepartmentFileShareAudience.values:
        raise ShareInvalid("audience — members или anyone")
    if audience == DepartmentFileShareAudience.ANYONE and confirm_external is not True:
        raise ShareInvalid(CONFIRM_EXTERNAL)
    row = dfs._file_row_or_404(file_id)
    assert_can_share(token, row.department_id)
    raw = secrets.token_urlsafe(32)
    now = timezone.now()
    with transaction.atomic():
        share = DepartmentFileShare.objects.create(
            file_id=row.id, file_name=row.name, department_id=row.department_id,
            kind=DepartmentFileShareKind.LINK, audience=audience, token_hash=_hash(raw),
            created_by_user_id=token.user_id, created_by_name=_author_name(token),
            created_at=now, expires_at=now + datetime.timedelta(days=days),
        )
        _event(share.id, DepartmentFileShareAction.CREATED, actor_id=token.user_id,
               audit=audit).save()
    return {**_share_out(share, {}, can_revoke=True), "token": raw, "path": "/s/f/" + raw}


# ── списки ──────────────────────────────────────────────────────────────

def list_shares(token, file_id: int) -> list[dict]:
    """Действующие доступы файла (таблица спеки §2.3 п.7): папка, глава или
    кадровая служба. Глава, кадровая служба и ``is_elevated`` видят и доступы
    файла неактивного отдела."""
    row = (DepartmentFile.objects.select_related("department")
           .filter(id=file_id).first())
    if row is None:
        raise dfs.DepartmentFileNotFound
    privileged = _privileged(token, row.department_id)
    if not privileged:
        dfs.assert_department_access(token, row.department_id)
    shares = list(DepartmentFileShare.objects
                  .filter(_active_q(timezone.now()), file_id=file_id)
                  .order_by("expires_at", "id"))
    names = _names_for(shares)
    return [_share_out(s, names, can_revoke=privileged or s.created_by_user_id == token.user_id)
            for s in shares]


def list_issued_shares(token, *, created_by_me: bool, department_id: int | None) -> list[dict]:
    """Список выдач (п.9а) — способ найти ``share_id`` тому, у кого нет папки:
    ``created_by_me`` — свои по всем отделам, ``department_id`` — выдачи
    отдела по таблице п.7. Ровно один из двух — проверяет вьюха."""
    qs = DepartmentFileShare.objects.filter(_active_q(timezone.now()))
    if created_by_me:
        qs = qs.filter(created_by_user_id=token.user_id)
        privileged_by_department = None
    else:
        department = Department.objects.filter(id=department_id).first()
        if department is None:
            raise dfs.DepartmentNotFound
        privileged = _privileged(token, department_id)
        if not privileged:
            dfs.assert_department_access(token, department_id)
        qs = qs.filter(department_id=department_id)
        privileged_by_department = privileged
    shares = list(qs.order_by("expires_at", "id")[:ISSUED_LIMIT])
    names = _names_for(shares)
    out = []
    for share in shares:
        is_author = share.created_by_user_id == token.user_id
        can_revoke = is_author if privileged_by_department is None else (
            privileged_by_department or is_author)
        out.append({**_share_out(share, names, can_revoke=can_revoke),
                    "file_id": share.file_id, "file_name": share.file_name})
    return out


def shared_with_me(token) -> list[dict]:
    """«Мне поделились» — действующие ``user``-доступы вызывающего к живым
    файлам активных отделов, от ближайшего срока."""
    if token.user_id is None:
        return []
    shares = (DepartmentFileShare.objects
              .filter(_active_q(timezone.now()), kind=DepartmentFileShareKind.USER,
                      user_id=token.user_id, file__department__is_active=True)
              .select_related("file", "file__department")
              .order_by("expires_at", "id"))
    return [
        {
            "share_id": share.id,
            "file": {**dfs._to_file_out(share.file), "extension": dfs._extension(share.file.name)},
            "department_name": share.file.department.name,
            "shared_by_name": share.created_by_name,
            "expires_at": share.expires_at.isoformat(),
        }
        for share in shares
    ]


# ── отзыв ───────────────────────────────────────────────────────────────

def revoke_share(token, share_id: int, *, audit: dict | None = None) -> None:
    """Отзыв по таблице п.7: автор, глава, кадровая служба, ``is_elevated``.
    Коллега с папкой — 403, все прочие — тот же 404, что на несуществующий
    ``share_id``. Повторный отзыв — без второго события. Активность отдела
    и наличие файла не проверяются."""
    share = DepartmentFileShare.objects.filter(id=share_id).first()
    if share is None:
        raise ShareNotFound
    is_author = token.user_id is not None and share.created_by_user_id == token.user_id
    if not (is_author or _privileged(token, share.department_id)):
        if _has_folder(token, share.department_id):
            raise ShareForbidden(CANNOT_REVOKE)
        raise ShareNotFound
    if share.revoked_at is not None:
        return
    with transaction.atomic():
        updated = (DepartmentFileShare.objects
                   .filter(id=share.id, revoked_at__isnull=True)
                   .update(revoked_at=timezone.now(), revoked_by_user_id=token.user_id))
        if updated:
            _event(share.id, DepartmentFileShareAction.REVOKED, actor_id=token.user_id,
                   audit=audit).save()


# ── получатель user-доступа (для department_file_service) ──────────────

def active_user_share(token, file_id: int) -> DepartmentFileShare | None:
    """Действующий ``user``-доступ вызывающего к файлу — строка с наибольшим
    ``expires_at``, затем ``id``."""
    if token.user_id is None:
        return None
    return (DepartmentFileShare.objects
            .filter(_active_q(timezone.now()), kind=DepartmentFileShareKind.USER,
                    user_id=token.user_id, file_id=file_id)
            .order_by("-expires_at", "-id").first())


def record_recipient_open(share: DepartmentFileShare, token, *, mode: str,
                          audit: dict | None) -> None:
    """Открытие файла получателем: событие ``opened`` и ``download_count + 1``."""
    with transaction.atomic():
        DepartmentFileShare.objects.filter(id=share.id).update(
            download_count=F("download_count") + 1)
        _event(share.id, DepartmentFileShareAction.OPENED, actor_id=token.user_id,
               audit=audit, reason=mode).save()


# ── поиск получателей ───────────────────────────────────────────────────

def share_recipients(token, q: str, limit: int = RECIPIENTS_DEFAULT_LIMIT) -> list[dict]:
    """Кому можно выдать доступ: участники компании со входом и действующей
    учёткой, без вызывающего, по вхождению ``q`` в имя, логин или почту.

    Порядок — от состава компании (``companies_interface.login_members``, один
    вызов: краткие данные уже в ответе), а не от поиска по платформе: тот
    после обрезки терял бы участников на частом запросе."""
    needle = (q or "").strip()
    if len(needle) < 2:
        raise ShareInvalid("Запрос — от 2 символов")
    if (isinstance(limit, bool) or not isinstance(limit, int)
            or not 1 <= limit <= RECIPIENTS_MAX_LIMIT):
        raise ShareInvalid(f"limit — от 1 до {RECIPIENTS_MAX_LIMIT}")
    if not token.is_elevated:
        employee = dfs.employee_for_user(token)
        if employee is None or employee.department_id is None:
            raise ShareForbidden("Department access denied")
        if employee.status != EmployeeStatus.ACTIVE:
            raise ShareForbidden(CANNOT_SHARE)
    slug = token.company
    if not slug:
        return []
    needle = needle.casefold()
    found = [
        m for m in companies_interface.login_members(slug)
        if m["user_id"] != token.user_id and any(
            needle in (m[key] or "").casefold() for key in ("full_name", "username", "email"))
    ]
    found.sort(key=lambda m: ((m["full_name"] or "").casefold(), m["user_id"]))
    return [{"user_id": m["user_id"], "name": m["full_name"] or m["username"],
             "email": m["email"]} for m in found[:limit]]


# ── открытие ссылки ─────────────────────────────────────────────────────

def _deny(reason: str, ip: str | None) -> LinkNotFound:
    logger.warning("share_link_denied action=file_%s ip=%s", reason, ip)
    return LinkNotFound()


def open_link(request, raw_token: str, *, mode: str, anonymous: bool) -> dict:
    """Открыть файл по ссылке: ``{"file", "expires_at", "audience",
    "shared_by_name" | "company_name", "link": {"url", "expires_at"}}``.

    Первый шаг — контекст компании (G-21): без него 404 до лимита и до
    любого запроса к БД. Лимит — по IP у анонимной ручки и по пользователю у
    JWT (сотрудники офиса делят ``X-Real-IP`` за одним NAT). Все отказы — один
    ``LinkNotFound``; известная ссылка пишет ещё событие ``denied``."""
    if getattr(request, "company", None) is None:
        raise LinkNotFound
    audit = audit_from_request(request)
    ip = audit["ip"]
    token = None if anonymous else request.token
    if anonymous:
        bucket, key = "hr_file_share_open_ip", ip or "unknown"
    else:
        bucket, key = "hr_file_share_open_user", str(token.user_id)
    limit = max(1, int(settings.HR_FILE_SHARE_OPEN_LIMIT))
    if not ratelimit.hit(bucket, key, limit=limit, window=OPEN_WINDOW_SECONDS):
        raise LinkRateLimited(ratelimit.retry_after(bucket, key, OPEN_WINDOW_SECONDS))

    share = (DepartmentFileShare.objects
             .select_related("file", "file__department")
             .filter(token_hash=_hash(raw_token), kind=DepartmentFileShareKind.LINK)
             .first())
    if share is None:
        raise _deny("unknown", ip)
    actor_id = None if token is None else token.user_id
    now = timezone.now()
    reason = None
    if share.revoked_at is not None:
        reason = "revoked"
    elif share.expires_at <= now:
        reason = "expired"
    elif share.file_id is None:
        reason = "file_gone"
    elif not share.file.department.is_active:
        reason = "department_gone"
    elif anonymous and share.audience == DepartmentFileShareAudience.MEMBERS:
        reason = "audience"

    link = None
    if reason is None:
        from apps.media_files import interface as media_interface

        link = media_interface.signed_url(
            share.file.media_file_id, ttl=dfs.LINK_TTL_SECONDS,
            disposition="attachment" if mode == "attachment" else None,
        )
        if link is None:
            reason = "file_gone"
    if reason is not None:
        _event(share.id, DepartmentFileShareAction.DENIED, actor_id=actor_id, audit=audit,
               reason=reason).save()
        raise _deny(reason, ip)

    with transaction.atomic():
        DepartmentFileShare.objects.filter(id=share.id).update(
            download_count=F("download_count") + 1)
        _event(share.id, DepartmentFileShareAction.OPENED, actor_id=actor_id, audit=audit,
               reason=mode).save()

    file = share.file
    out = {
        "file": {"name": file.name, "mime_type": file.mime_type,
                 "extension": dfs._extension(file.name), "file_size": file.file_size},
        "expires_at": share.expires_at.isoformat(),
        "audience": share.audience,
        "link": {
            "url": link["url"],
            "expires_at": datetime.datetime.fromtimestamp(
                link["exp"], tz=datetime.timezone.utc).isoformat(),
        },
    }
    if anonymous:
        company = companies_interface.get_company(request.company["slug"])
        out["company_name"] = (company or {}).get("name", "")
    else:
        out["shared_by_name"] = share.created_by_name
    return out
