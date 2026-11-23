"""Клиент Bot API Telegram. Токен бота наружу не попадает: ни в текст ошибки,
ни в лог — от httpx остаётся только имя типа исключения."""

from __future__ import annotations

import httpx
from django.conf import settings

DEFAULT_RETRY_AFTER = 30


class TelegramError(Exception):
    """Сбой отправки в Telegram — текст без адреса запроса (в нём токен бота)."""


class TelegramBlocked(TelegramError):
    """Бот заблокирован пользователем или чат недоступен: повторять бесполезно."""


class TelegramRateLimited(TelegramError):
    def __init__(self, message: str, retry_after: int = DEFAULT_RETRY_AFTER):
        super().__init__(message)
        self.retry_after = retry_after


def call(method: str, payload: dict) -> dict:
    token = getattr(settings, "NOTIFY_TELEGRAM_BOT_TOKEN", "")
    try:
        response = httpx.post(f"https://api.telegram.org/bot{token}/{method}",
                              json=payload, timeout=10.0)
    except httpx.HTTPError as exc:
        raise TelegramError(f"Telegram недоступен: {type(exc).__name__}") from None
    if response.is_error:
        try:
            body = response.json()
        except ValueError:
            body = {}
        if not isinstance(body, dict):
            body = {}
        description = str(body.get("description") or "")
        status = response.status_code
        message = f"Telegram ответил {status}: {(description or response.text)[:300]}"
        if token:
            message = message.replace(token, "***")
        if status == 403 or (status == 400 and "chat not found" in description.lower()):
            raise TelegramBlocked(message)
        if status == 429:
            params = body.get("parameters")
            try:
                retry_after = int((params or {}).get("retry_after") or DEFAULT_RETRY_AFTER)
            except (TypeError, ValueError, AttributeError):
                retry_after = DEFAULT_RETRY_AFTER
            raise TelegramRateLimited(message, retry_after)
        raise TelegramError(message)
    try:
        return response.json().get("result") or {}
    except (ValueError, AttributeError):
        return {}


def send_message(chat_id: str, text: str, *, reply_markup: dict | None = None) -> None:
    payload: dict = {"chat_id": chat_id, "text": text, "parse_mode": "HTML",
                     "disable_web_page_preview": True}
    if reply_markup:
        payload["reply_markup"] = reply_markup
    call("sendMessage", payload)
