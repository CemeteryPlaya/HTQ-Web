"""Доставка уведомления по каналу: e-mail и Telegram, с повтором (outbox).

Состояние ``sent`` проверяется первым: повторный запуск задачи (брокер
доставил её дважды) письма не дублирует. Сбой — ``RetryLater``: задача
Celery повторит с паузой; после ``MAX_ATTEMPTS`` — ``failed`` и строка
``FALLBACK`` в лог (алерт ``htqweb-fallback-worker-logs``). Ответ 429
Telegram — не сбой: ``attempts`` он не тратит, у него свой предел
``RATE_LIMIT_MAX`` (счётчик ``Delivery.rate_limited``).
"""

from __future__ import annotations

import random
from datetime import timedelta

from django.conf import settings
from django.core.mail import send_mail
from django.db import transaction
from django.db.models import Q
from django.utils import timezone

from apps.notifications.models import ChannelPrefs, Delivery, DeliveryState, TelegramLink
from apps.companies import interface as companies
from apps.users import interface as users
from htqweb.fallback import fallback

from . import groups, links, telegram, telegram_api, telegram_format
from .telegram_api import TelegramBlocked, TelegramError, TelegramRateLimited  # noqa: F401

MAX_ATTEMPTS = 5
#: Ответов 429 подряд у одной доставки — дальше ``failed``.
RATE_LIMIT_MAX = 10
#: Потолок паузы, которую просит Telegram (``retry_after``), секунд.
RATE_LIMIT_MAX_PAUSE = 600
#: Разброс к паузе: доставки, упёршиеся в лимит вместе, не возвращаются пачкой.
RATE_LIMIT_JITTER = 30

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
    def __init__(self, message: str = "", countdown: int | None = None):
        super().__init__(message)
        self.countdown = countdown


def _link(note) -> str:
    return links.absolute_for(note.recipient_id, note.company_slug or None, note.url)


def _send_email(item: Delivery) -> bool:
    briefs = users.get_users_brief([item.notification.recipient_id])
    email = briefs[0]["email"] if briefs else ""
    if not email:
        return False
    note = item.notification
    body = "\n\n".join(part for part in (note.title, note.text, _link(note)) if part)
    send_mail(note.title, body, None, [email], fail_silently=False)
    return True


def _recipient_may_receive(note) -> bool:
    """Доступ мог измениться, пока доставка стояла в очереди (спека §8.5а)."""
    uid = note.recipient_id
    brief = users.get_user_brief(uid)
    if not brief or not brief.get("is_active"):
        return False
    slug = note.company_slug
    if slug:
        member_of = set(companies.user_company_slugs(uid))
        if not ({slug, *companies.companies_delegating_bpp_to(slug)} & member_of):
            return False
    return True


def _telegram_wanted(note) -> bool:
    """Канал и раздел события получатель мог выключить, пока доставка ждала."""
    prefs = ChannelPrefs.objects.filter(user_id=note.recipient_id).first()
    return bool(prefs and prefs.telegram
                and groups.group_of(note.event, note.target_type) not in prefs.telegram_muted)


def _send_telegram(item: Delivery) -> bool:
    token = getattr(settings, "NOTIFY_TELEGRAM_BOT_TOKEN", "")
    note = item.notification
    link = TelegramLink.objects.filter(user_id=note.recipient_id).exclude(chat_id="").first()
    if not token or link is None or not _telegram_wanted(note):
        return False
    link_slug = links.link_target(note.recipient_id, note.company_slug or None)
    company = companies.get_company(link_slug) if link_slug else None
    text, markup = telegram_format.render(
        group_key=groups.group_of(note.event, note.target_type),
        company_name=(company or {}).get("name"), title=note.title, text=note.text,
        url=links.absolute(note.url, link_slug))
    try:
        telegram_api.send_message(link.chat_id, text, reply_markup=markup)
    except TelegramBlocked as exc:
        # Снимать — именно этот чат: пока шла отправка, человек мог
        # привязать новый, и его отказ старого чата не касается.
        exc.chat_id = link.chat_id
        raise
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
        countdown = None
        try:
            # Доступ мог измениться, пока доставка стояла в очереди: данные
            # компании не должны уйти человеку, у которого доступа больше нет.
            sent = (_recipient_may_receive(item.notification)
                    and _SENDERS[item.channel](item))
        except TelegramBlocked as exc:
            # Бот заблокирован: повторы бесполезны, привязку снимаем.
            item.last_error = str(exc)[:1000]
            item.state = DeliveryState.FAILED
            item.save(update_fields=["attempts", "last_error", "state"])
            telegram.unlink(item.notification.recipient_id,
                            chat_id=getattr(exc, "chat_id", None))
            return
        except TelegramRateLimited as exc:
            # Лимит частоты — не сбой: попытку не засчитываем, считаем отдельно.
            item.attempts -= 1
            item.rate_limited += 1
            item.last_error = str(exc)[:1000]
            if item.rate_limited >= RATE_LIMIT_MAX:
                item.state = DeliveryState.FAILED
                item.save(update_fields=["rate_limited", "last_error", "state"])
                fallback("notifications.delivery.rate_limit_gave_up", None,
                         reason="уведомление не доставлено: лимит Telegram", exc=exc,
                         expected=True, channel=item.channel)
                return
            item.save(update_fields=["rate_limited", "last_error"])
            retry = exc
            countdown = (min(exc.retry_after, RATE_LIMIT_MAX_PAUSE)
                         + random.randint(0, RATE_LIMIT_JITTER))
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
        raise RetryLater(str(retry), countdown=countdown) from retry


def redeliver_pending(*, limit: int = REDELIVER_BATCH) -> int:
    """Поставить в очередь застрявшие ``pending``-доставки; число поставленных.

    Двойной отправки нет: ``deliver`` берёт строку под блокировкой и выходит,
    если она уже не ``pending``, — даже если строка всё-таки была в очереди.
    Брокер снова недоступен — ``fallback`` и выход: строки остаются
    ``pending``, их подберёт следующий проход.
    """
    from apps.notifications.tasks import deliver

    now = timezone.now()
    # Ответ 429 попытку не тратит, но строка с ним — уже в цепочке повторов.
    tried = Q(attempts__gt=0) | Q(rate_limited__gt=0)
    ids = list(Delivery.objects.filter(
        state=DeliveryState.PENDING, notification__created_at__gte=now - MAX_AGE,
    ).filter(
        (~tried & Q(notification__created_at__lt=now - REQUEUE_AFTER))
        | (tried & Q(notification__created_at__lt=now - RETRY_CHAIN_DEAD_AFTER)),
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
