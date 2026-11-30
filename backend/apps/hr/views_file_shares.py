"""Ручки «Поделиться» файлом отдела (волна 2, R2.3а, спека §2.3).

Тонкие диспетчеры: разбор → ``services/department_file_share_service.py``
→ ответ. Шесть JWT-ручек первой строкой зовут ``_no_company_response``
(G-21): без контекста компании — 403 ``company_required`` раньше любого
запроса к ``hr_*``. Две ручки по ссылке (``shared-files``, ``public/files``)
без компании отвечают тем же 404, что на неизвестный токен (G-19), и все
свои ответы (200, 404, 422, 429) отдают с ``Cache-Control: no-store``,
``X-Robots-Tag: noindex, nofollow`` и ``Referrer-Policy: no-referrer``.

В реестре самообслуживания (``apps/access/self_service.py``) — семь ключей
``scoped``; диспетчер ``department_file_shares`` и анонимная
``public_shared_file`` туда не входят.
"""
from __future__ import annotations

from django.http import HttpResponse, JsonResponse

from apps.companies import interface as companies_interface
from htqweb.http import api_view, json_error

from . import schemas
from .services import department_file_service as dept_file_svc
from .services import department_file_share_service as share_svc
from .views import _no_company_response

_LINK_MODES = ("inline", "attachment")


def _error(exc: Exception) -> JsonResponse:
    if isinstance(exc, dept_file_svc.DepartmentFileNotFound):
        return json_error("Department file not found", 404)
    if isinstance(exc, dept_file_svc.DepartmentNotFound):
        return json_error("Department not found", 404)
    if isinstance(exc, dept_file_svc.DepartmentAccessDenied):
        return json_error("Department access denied", 403)
    if isinstance(exc, share_svc.ShareNotFound):
        return json_error("Share not found", 404)
    if isinstance(exc, share_svc.ShareForbidden):
        return json_error(exc.detail, 403)
    if isinstance(exc, share_svc.ShareInvalid):
        return json_error(exc.detail, 422)
    raise exc


_ERRORS = (
    dept_file_svc.DepartmentFileNotFound,
    dept_file_svc.DepartmentNotFound,
    dept_file_svc.DepartmentAccessDenied,
    share_svc.ShareNotFound,
    share_svc.ShareForbidden,
    share_svc.ShareInvalid,
)


# ── поиск получателей, «Мне поделились» ─────────────────────────────────

@api_view(methods=("GET",), auth="jwt")
def department_file_share_recipients(request):
    if (denied := _no_company_response(request)) is not None:
        return denied
    raw_limit = request.GET.get("limit", str(share_svc.RECIPIENTS_DEFAULT_LIMIT))
    try:
        limit = int(raw_limit)
    except (TypeError, ValueError):
        return json_error({"limit": "must be an integer"}, 422)
    try:
        return share_svc.share_recipients(request.token, request.GET.get("q", ""), limit)
    except _ERRORS as exc:
        return _error(exc)


@api_view(methods=("GET",), auth="jwt")
def department_files_shared_with_me(request):
    if (denied := _no_company_response(request)) is not None:
        return denied
    return share_svc.shared_with_me(request.token)


# ── доступы файла ───────────────────────────────────────────────────────

@api_view(methods=("GET",), auth="jwt")
def _list_file_shares(request, file_id: int):
    if (denied := _no_company_response(request)) is not None:
        return denied
    try:
        return share_svc.list_shares(request.token, file_id)
    except _ERRORS as exc:
        return _error(exc)


@api_view(methods=("POST",), auth="jwt", body=schemas.DepartmentFileShareCreate, status=201)
def _create_file_share(request, file_id: int, data: schemas.DepartmentFileShareCreate):
    if (denied := _no_company_response(request)) is not None:
        return denied
    audit = share_svc.audit_from_request(request)
    try:
        if data.kind == "user":
            return share_svc.share_with_users(
                request.token, file_id, user_ids=data.user_ids,
                expires_in_days=data.expires_in_days, audit=audit,
            )
        return share_svc.create_link(
            request.token, file_id, audience=data.audience,
            expires_in_days=data.expires_in_days, confirm_external=data.confirm_external,
            audit=audit,
        )
    except _ERRORS as exc:
        return _error(exc)


def department_file_shares(request, file_id: int):
    if request.method == "GET":
        return _list_file_shares(request, file_id)
    if request.method == "POST":
        return _create_file_share(request, file_id)
    return json_error("Method Not Allowed", 405)


# ── список выдач, отзыв ─────────────────────────────────────────────────

@api_view(methods=("GET",), auth="jwt")
def department_file_shares_list(request):
    """``?created_by=me`` — свои выдачи, ``?department_id=<int>`` — выдачи
    отдела (спека §2.3 п.9а). Ровно один из двух параметров, иначе 422."""
    if (denied := _no_company_response(request)) is not None:
        return denied
    created_by = request.GET.get("created_by")
    department_raw = request.GET.get("department_id")
    if (created_by is None) == (department_raw is None):
        return json_error("Укажите ровно один параметр: created_by=me или department_id", 422)
    department_id = None
    if created_by is not None:
        if created_by != "me":
            return json_error({"created_by": "only 'me' is supported"}, 422)
    else:
        try:
            department_id = int(department_raw)
        except (TypeError, ValueError):
            return json_error({"department_id": "must be an integer"}, 422)
    try:
        return share_svc.list_issued_shares(
            request.token, created_by_me=created_by is not None, department_id=department_id,
        )
    except _ERRORS as exc:
        return _error(exc)


@api_view(methods=("DELETE",), auth="jwt")
def department_file_share_revoke(request, share_id: int):
    if (denied := _no_company_response(request)) is not None:
        return denied
    try:
        share_svc.revoke_share(request.token, share_id,
                               audit=share_svc.audit_from_request(request))
    except _ERRORS as exc:
        return _error(exc)
    return HttpResponse(status=204)


# ── открытие ссылки ─────────────────────────────────────────────────────

def _link_response(payload: dict, status: int = 200, headers: dict | None = None) -> JsonResponse:
    """Готовый ответ ручки по ссылке: секрет в адресе не кэшируется, не
    индексируется и не уходит в ``Referer``. ``SecurityMiddleware`` ставит
    ``Referrer-Policy`` через ``setdefault`` и значение вьюхи не перетирает."""
    response = JsonResponse(payload, status=status)
    response["Cache-Control"] = "no-store"
    response["X-Robots-Tag"] = "noindex, nofollow"
    response["Referrer-Policy"] = "no-referrer"
    for name, value in (headers or {}).items():
        response[name] = value
    return response


def _not_found() -> JsonResponse:
    return _link_response({"detail": "Link not found"}, 404)


def _open(request, token: str, *, anonymous: bool) -> JsonResponse:
    # Компания — первым шагом, до разбора режима и до любого запроса (G-21).
    if getattr(request, "company", None) is None:
        return _not_found()
    mode = request.GET.get("mode", "inline")
    if mode not in _LINK_MODES:
        return _link_response({"detail": {"mode": "must be 'inline' or 'attachment'"}}, 422)
    if not anonymous and not companies_interface.user_may_enter_company(
            request.token.user_id, request.company["slug"]):
        # Членство отозвано, а access-токен ещё жив: тот же 404.
        return _not_found()
    try:
        payload = share_svc.open_link(request, token, mode=mode, anonymous=anonymous)
    except share_svc.LinkNotFound:
        return _not_found()
    except share_svc.LinkRateLimited as exc:
        return _link_response(
            {"detail": f"Слишком много запросов. Повторите через {exc.retry_after} с.",
             "code": "rate_limited"},
            429, {"Retry-After": str(exc.retry_after)},
        )
    return _link_response(payload)


@api_view(methods=("GET",), auth="jwt")
def shared_file_by_token(request, token: str):
    """``GET /shared-files/<token>`` — ссылка, открытая сотрудником со входом
    (``members`` и ``anyone``); в ответе — имя автора."""
    return _open(request, token, anonymous=False)


@api_view(methods=("GET",), auth=None)
def public_shared_file(request, token: str):
    """``GET /public/files/<token>`` — анонимное открытие ссылки ``anyone``;
    в ответе — название компании, а не имя сотрудника. Под ``public/``,
    чтобы на ручку легла зона nginx ``api_public``."""
    return _open(request, token, anonymous=True)
