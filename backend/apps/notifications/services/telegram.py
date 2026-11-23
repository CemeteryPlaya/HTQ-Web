"""Привязка чата Telegram к учётной записи (Q-E20).

Пользователь жмёт «Подключить Telegram» → получает ссылку на бота с
одноразовым кодом (15 минут) → бот присылает вебхуком ``/start <код>`` →
сохраняем ``chat_id``. Вебхук проверяет секрет Telegram
(``X-Telegram-Bot-Api-Secret-Token``) — без него любой мог бы привязать
свой чат к чужому коду.
"""

from __future__ import annotations

import secrets
from datetime import timedelta

from django.conf import settings
from django.db import transaction
from django.utils import timezone

from apps.notifications.models import TelegramLink
from htqweb.errors import DomainError
from htqweb.fallback import fallback

CODE_TTL = timedelta(minutes=15)


def available() -> bool:
    """Бот настроен целиком: токен (отправка), имя (ссылка на бота) и секрет
    вебхука (приём ``/start``). Без любого из трёх привязка не сработает."""
    return all(getattr(settings, name, "") for name in (
        "NOTIFY_TELEGRAM_BOT_TOKEN", "NOTIFY_TELEGRAM_BOT_NAME",
        "NOTIFY_TELEGRAM_WEBHOOK_SECRET"))


def start_link(user_id: int) -> str:
    if not available():
        raise DomainError(
            "E-NTF-03",
            "Telegram-бот портала не настроен — подключить Telegram пока нельзя. "
            "Пользуйтесь колокольчиком и e-mail или обратитесь к администратору.",
            status=503)
    code = secrets.token_urlsafe(12)
    TelegramLink.objects.update_or_create(
        user_id=user_id, defaults={"link_code": code,
                                   "code_expires_at": timezone.now() + CODE_TTL})
    return f"https://t.me/{settings.NOTIFY_TELEGRAM_BOT_NAME}?start={code}"


def secret_ok(header_value: str) -> bool:
    expected = getattr(settings, "NOTIFY_TELEGRAM_WEBHOOK_SECRET", "")
    return bool(expected) and secrets.compare_digest(header_value or "", expected)


STALE = "Ссылка устарела. Получите новую на странице настроек уведомлений портала."
NOT_PRIVATE = "Подключите бота в личном чате с ним — в группы уведомления не отправляются."
HELP = ("Это бот уведомлений портала HTQ. Чтобы подключиться, нажмите «Подключить Telegram» "
        "на странице настроек уведомлений портала.")
STOPPED = "Уведомления отключены. Подключить снова — на странице настроек уведомлений портала."
GOODBYE = "Telegram отключён на портале — уведомления сюда больше не придут."


def _reply(chat_id, text: str) -> dict:
    return {"method": "sendMessage", "chat_id": chat_id, "text": text}


def _linked_text() -> str:
    text = "Telegram подключён к порталу HTQ: сюда будут приходить уведомления."
    base = (getattr(settings, "PUBLIC_BASE_URL", "") or "").rstrip("/")
    if base:
        text += f" Выбрать разделы: {base}/settings/notifications"
    return text


#: Id чата Telegram — до 52 бит; длиннее — не Telegram (и не влезет в ``chat_id``).
_CHAT_ID_MAX_LEN = 20


def _valid_chat_id(value) -> bool:
    """Тело вебхука — чужие данные: кривой ``chat.id`` — молчание, а не 500."""
    if isinstance(value, bool) or not isinstance(value, (int, str)):
        return False
    text = str(value)
    digits = text.removeprefix("-")
    return 0 < len(text) <= _CHAT_ID_MAX_LEN and digits.isascii() and digits.isdigit()


def handle_update(update: dict) -> dict | None:
    """Ответ бота на обновление — телом ответа на вебхук (без исходящего запроса)."""
    message = update.get("message")
    if not isinstance(message, dict) or not isinstance(message.get("text"), str):
        return None
    chat = message.get("chat")
    chat_id = chat.get("id") if isinstance(chat, dict) else None
    if not _valid_chat_id(chat_id):
        return None
    text = message["text"].strip()
    command, _, arg = text.partition(" ")
    command = command.split("@", 1)[0]
    if command == "/stop":
        for user_id in list(TelegramLink.objects.filter(chat_id=str(chat_id))
                            .values_list("user_id", flat=True)):
            unlink(user_id, chat_id=str(chat_id))
        return _reply(chat_id, STOPPED)
    if command == "/start" and arg.strip():
        if chat.get("type") != "private":
            return _reply(chat_id, NOT_PRIVATE)
        return _reply(chat_id, _linked_text() if _bind(arg.strip(), str(chat_id)) else STALE)
    return _reply(chat_id, HELP)


def _bind(code: str, chat_id: str) -> bool:
    from apps.notifications.models import ChannelPrefs

    with transaction.atomic():
        link = (TelegramLink.objects.select_for_update()
                .filter(link_code=code, code_expires_at__gt=timezone.now()).first())
        if link is None:
            return False
        for other in TelegramLink.objects.filter(chat_id=chat_id).exclude(pk=link.pk):
            unlink(other.user_id, chat_id=chat_id)
        link.chat_id, link.link_code, link.code_expires_at = chat_id, "", None
        link.linked_at = timezone.now()
        link.save(update_fields=["chat_id", "link_code", "code_expires_at", "linked_at"])
        ChannelPrefs.objects.update_or_create(user_id=link.user_id, defaults={"telegram": True})
    return True


def disconnect(user_id: int) -> None:
    """Отвязка с портала: стереть чат и попрощаться (сбой прощания не мешает)."""
    from apps.notifications.services import telegram_api

    link = TelegramLink.objects.filter(user_id=user_id).exclude(chat_id="").first()
    chat_id = link.chat_id if link else ""
    unlink(user_id)
    if not chat_id:
        return
    try:
        telegram_api.send_message(chat_id, GOODBYE)
    except telegram_api.TelegramError as exc:
        fallback("notifications.telegram.goodbye_failed", None,
                 reason="не удалось сообщить в чат об отключении", exc=exc, expected=True)


def is_linked(user_id: int) -> bool:
    return TelegramLink.objects.filter(user_id=user_id).exclude(chat_id="").exists()


def unlink(user_id: int, chat_id: str | None = None) -> bool:
    """Снять привязку (бот заблокирован): стереть чат и выключить Telegram.

    ``chat_id`` — снимать, только если привязан именно этот чат: отказ
    старого чата не должен снимать привязку, сделанную тем временем заново.
    Привязан другой — ничего не меняется."""
    from apps.notifications.models import ChannelPrefs

    links = TelegramLink.objects.filter(user_id=user_id).exclude(chat_id="")
    if chat_id is not None:
        links = links.filter(chat_id=str(chat_id))
    cleared = links.update(chat_id="", link_code="", code_expires_at=None)
    if chat_id is not None and not cleared:
        return False
    switched = ChannelPrefs.objects.filter(user_id=user_id, telegram=True).update(telegram=False)
    return bool(cleared or switched)
