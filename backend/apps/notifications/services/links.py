"""Ссылка уведомления: путь по типу цели и адрес под получателя.

Путь считает сервер (``PATHS`` — зеркало ``notificationTargetUrl`` на
фронте, сторож ``test_links_mirror``), чтобы e-mail и Telegram вели туда же,
куда клик в колокольчике. Адрес абсолютный: в письме относительный путь не
кликабелен, а страницы компании читают её таблицы только на её поддомене.
"""

from __future__ import annotations

from django.conf import settings

from apps.companies import interface as companies

#: Шаблоны путей по ``target_type``; ``{id}`` — ``target_id``.
PATHS: dict[str, str] = {
    "task": "/tasks/{id}",
    "calendar_event": "/calendar?event={id}",
    "employee": "/hr/employees/{id}",
    "chat": "/messenger?room={id}",
    "messenger_room": "/messenger?room={id}",
    "conference_session": "/conference/history/{id}",
    "email_message": "/email",
    "hr_identity_request": "/hr/identity-requests?request={id}",
}


def path_for(target_type: str, target_id: str) -> str:
    """Путь к первоисточнику; пусто, если правила нет или нужен id, а его нет."""
    template = PATHS.get(target_type or "")
    if template is None:
        return ""
    if "{id}" in template:
        if not target_id:
            return ""
        return template.format(id=target_id)
    return template


def link_company(user_id: int, slug: str | None) -> str | None:
    """Компания, на чей поддомен вести человека по позиции компании ``slug``.

    Решение 19.10: ПМ без входа в головной офис работает с его БЗО через свою
    компанию (``Company.bpp_data_company``) — туда и ссылка; на поддомен
    головного офиса его просто не пустят.
    """
    if slug is None or companies.user_may_enter_company(user_id, slug):
        return slug
    for delegator in companies.companies_delegating_bpp_to(slug):
        if companies.user_may_enter_company(user_id, delegator):
            return delegator
    return slug


def absolute(path: str, slug: str | None) -> str:
    """Ссылка абсолютная: в письме и Telegram относительный путь не
    кликабелен. Позиция компании ведёт на её поддомен (там её таблицы),
    общая — на голый домен ``PUBLIC_BASE_URL``."""
    if not path.startswith("/"):
        return path
    base = companies.public_url(slug) if slug else None
    base = base or (getattr(settings, "PUBLIC_BASE_URL", "") or "").rstrip("/")
    return f"{base}{path}" if base else path


def link_target(user_id: int, slug: str | None) -> str | None:
    """Компания, на чей поддомен ссылка действительно ведёт; ``None`` — на
    голый домен (там выбор компании), если человека в компанию не пустят."""
    resolved = link_company(user_id, slug)
    if resolved is not None and not companies.user_may_enter_company(user_id, resolved):
        return None
    return resolved


def absolute_for(user_id: int, slug: str | None, path: str) -> str:
    return absolute(path, link_target(user_id, slug))
