"""Доставка уведомления по каналу: e-mail и Telegram, с повтором (outbox).

Состояние ``sent`` проверяется первым: повторный запуск задачи (брокер
доставил её дважды) письма не дублирует. Сбой — ``RetryLater``: задача
Celery повторит с паузой; после ``MAX_ATTEMPTS`` — ``failed`` и строка
``FALLBACK`` в лог (алерт ``htqweb-fallback-worker-logs``).
"""

from __future__ import annotations

from datetime import timedelta

import httpx
from django.conf import settings
from django.core.mail import send_mail
from django.db import transaction
from django.db.models import Q
from django.utils import timezone

from apps.notifications.models import Delivery, DeliveryState, TelegramLink
from apps.users import interface as users
from htqweb.fallback import fallback

MAX_ATTEMPTS = 5

# Повторная постановка застрявших доставок (``redeliver_pending``). Своего
# времени у ``Delivery`` нет — возраст считается от уведомления: строка
# доставки заводится в той же транзакции.
#: Ни одной попытки дольше этого — в очередь не попала (сбой брокера в хуке
#: коммита, H-01). Меньше — хук коммита ещё может быть в пути.
REQUEUE_AFTER = timedelta(minutes=5)
#: Попытки были, но строка всё ещё ``pending`` — значит, она в цепочке
#: повторов Celery (паузы 60…300 с, в сумме ~10 мин). Старше этого цепочка
#: заведомо оборвалась (брокер упал на ``self.retry``) — подбираем.
RETRY_CHAIN_DEAD_AFTER = timedelta(minutes=30)
#: Старше — не досылаем: письмо о событии позавчерашнего дня уже шум.
MAX_AGE = timedelta(days=2)
#: Строк за один проход (раз в 5 минут) — после долгого простоя брокера
#: очередь не захлёбывается одним проходом.
REDELIVER_BATCH = 200


class RetryLater(Exception):
    pass


class TelegramError(Exception):
    """Сбой отправки в Telegram — текст без адреса запроса (в нём токен бота)."""


def _absolute(url: str) -> str:
    base = getattr(settings, "PUBLIC_BASE_URL", "").rstrip("/")
    return f"{base}{url}" if url.startswith("/") and base else url


def _send_email(item: Delivery) -> bool:
    briefs = users.get_users_brief([item.notification.recipient_id])
    email = briefs[0]["email"] if briefs else ""
    if not email:
        return False
    note = item.notification
    body = "\n\n".join(part for part in (note.title, note.text, _absolute(note.url)) if part)
    send_mail(note.title, body, None, [email], fail_silently=False)
    return True


def _send_telegram(item: Delivery) -> bool:
    token = getattr(settings, "NOTIFY_TELEGRAM_BOT_TOKEN", "")
    link = TelegramLink.objects.filter(user_id=item.notification.recipient_id).exclude(
        chat_id="").first()
    if not token or link is None:
        return False
    note = item.notification
    text = "\n".join(part for part in (note.title, note.text, _absolute(note.url)) if part)
    try:
        response = httpx.post(f"https://api.telegram.org/bot{token}/sendMessage",
                              json={"chat_id": link.chat_id, "text": text,
                                    "disable_web_page_preview": True}, timeout=10.0)
    except httpx.HTTPError as exc:
        # Текст исключения httpx может содержать адрес запроса, а в нём —
        # токен бота; наружу (last_error, лог, Loki) уходит только тип.
        # ``from None`` не даёт исходному исключению попасть в traceback.
        raise TelegramError(f"Telegram недоступен: {type(exc).__name__}") from None
    if response.is_error:
        raise TelegramError(f"Telegram ответил {response.status_code}: "
                            f"{response.text[:300].replace(token, '***')}")
    return True


_SENDERS = {"email": _send_email, "telegram": _send_telegram}


def deliver(delivery_id: int) -> None:
    retry: Exception | None = None
    with transaction.atomic():
        item = (Delivery.objects.select_for_update().select_related("notification")
                .filter(pk=delivery_id).first())
        if item is None or item.state != DeliveryState.PENDING:
            return
        item.attempts += 1
        try:
            sent = _SENDERS[item.channel](item)
        except Exception as exc:
            item.last_error = str(exc)[:1000]
            if item.attempts >= MAX_ATTEMPTS:
                item.state = DeliveryState.FAILED
                item.save(update_fields=["attempts", "last_error", "state"])
                fallback("notifications.delivery.gave_up", None,
                         reason="уведомление не доставлено", exc=exc, expected=True,
                         channel=item.channel)
                return
            # Счётчик и ошибка сохраняются в этой транзакции, а RetryLater
            # поднимается ПОСЛЕ неё: raise внутри atomic() откатил бы save.
            item.save(update_fields=["attempts", "last_error"])
            retry = exc
        else:
            item.state = DeliveryState.SENT if sent else DeliveryState.SKIPPED
            item.sent_at = timezone.now() if sent else None
            item.save(update_fields=["attempts", "state", "sent_at"])
    if retry is not None:
        raise RetryLater(str(retry)) from retry


def redeliver_pending(*, limit: int = REDELIVER_BATCH) -> int:
    """Поставить в очередь застрявшие ``pending``-доставки; число поставленных.

    Двойной отправки нет: ``deliver`` берёт строку под блокировкой и выходит,
    если она уже не ``pending``, — даже если строка всё-таки была в очереди.
    Брокер снова недоступен — ``fallback`` и выход: строки остаются
    ``pending``, их подберёт следующий проход.
    """
    from apps.notifications.tasks import deliver

    now = timezone.now()
    ids = list(Delivery.objects.filter(
        state=DeliveryState.PENDING, notification__created_at__gte=now - MAX_AGE,
    ).filter(
        Q(attempts=0, notification__created_at__lt=now - REQUEUE_AFTER)
        | Q(attempts__gt=0, notification__created_at__lt=now - RETRY_CHAIN_DEAD_AFTER),
    ).order_by("notification__created_at", "pk").values_list("pk", flat=True)[:limit])
    for done, delivery_id in enumerate(ids):
        try:
            deliver.delay(delivery_id)
        except Exception as exc:
            fallback("notifications.delivery.redeliver_failed", None,
                     reason="застрявшие доставки не поставлены в очередь", exc=exc,
                     left=len(ids) - done)
            return done
    return len(ids)
