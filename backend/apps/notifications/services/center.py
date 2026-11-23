"""Запись, лента и прочтение уведомлений (D-24)."""

from __future__ import annotations

from datetime import timedelta

from django.db import transaction
from django.db.models import Q
from django.http import Http404
from django.utils import timezone

from apps.notifications.models import Channel, ChannelPrefs, Delivery, Notification
from htqweb.fallback import fallback
from htqweb.http import uuid_or_404

from . import links, telegram
from .groups import group_of


def prefs_of(user_id: int) -> ChannelPrefs:
    return ChannelPrefs.objects.filter(user_id=user_id).first() or ChannelPrefs(user_id=user_id)


def serialize(row: Notification) -> dict:
    return {
        "id": str(row.id), "recipient_id": row.recipient_id,
        "company_slug": row.company_slug or None, "event": row.event, "title": row.title,
        "text": row.text, "url": row.url, "target_type": row.target_type or None,
        "target_id": row.target_id or None, "actor_id": row.actor_id,
        "actor_avatar_url": row.actor_avatar_url, "is_read": row.is_read,
        "read_at": row.read_at.isoformat() if row.read_at else None,
        "created_at": row.created_at.isoformat(),
    }


def _enqueue(delivery_ids: list[int]) -> None:
    from apps.notifications.tasks import deliver

    for index, delivery_id in enumerate(delivery_ids):
        try:
            deliver.delay(delivery_id)
        except Exception as exc:
            # Хук коммита: действие пользователя УЖЕ записано, и сбой брокера
            # (kombu, Redis) здесь превращал бы его в 500, а повтор — в 409
            # «уже решено» (H-01). Строки ``Delivery`` остаются в outbox
            # ``pending``; остальные id не пробуем — брокер тот же.
            fallback("notifications.center.enqueue_failed", None,
                     reason="доставка уведомления не поставлена в очередь", exc=exc,
                     delivery_ids=delivery_ids[index:])
            return


def _after_commit(delivery_ids: list[int], rows: list[Notification]) -> None:
    """Постановка доставки и мгновенный показ — независимо друг от друга:
    сбой брокера (в strict он поднимается наружу) не отменяет показ."""
    try:
        _enqueue(delivery_ids)
    finally:
        _realtime(rows)


def _realtime(rows: list[Notification]) -> None:
    """Мгновенный показ в колокольчике — best-effort, через Socket.IO."""
    from apps.messenger import interface as messenger

    for row in rows:
        try:
            messenger.dispatch_notification([row.recipient_id], {
                "type": "notification", "id": str(row.id), "title": row.title,
                "url": row.url, "event": row.event})
        except Exception as exc:
            # Мессенджер выключен или недоступен — запись в ленте уже есть,
            # колокольчик покажет её при следующем опросе.
            fallback("notifications.center.realtime_failed", None,
                     reason="мгновенный показ уведомления не удался", exc=exc,
                     expected=True)


def notify(*, recipients, event, title, text="", url="", company_slug=None,
           target_type="", target_id="", actor_id=None, actor_avatar_url=None,
           deliver=True, dedupe_window_seconds=None) -> list[str]:
    """Записать уведомление каждому получателю.

    ``deliver`` управляет только e-mail: ``False`` — письма нет (так пишет
    лента задач — письмо о каждом сообщении мессенджера было бы шумом).
    Telegram получает любое событие, если у получателя привязан чат и раздел
    события не выключен (``ChannelPrefs.telegram_muted``). ``dedupe_window_seconds`` —
    не писать, если такое же уведомление (получатель, актор, заголовок, цель)
    уже есть за это окно; такому получателю id не возвращается.
    """
    rows, deliveries = [], []
    title = title[:255]
    target_type, target_id = target_type or "", str(target_id or "")
    url = url or links.path_for(target_type, target_id)
    for user_id in dict.fromkeys(int(r) for r in recipients):
        # Компания — часть ключа: id задач и событий у каждой схемы свои, а
        # таблица центра одна на группу.
        if dedupe_window_seconds and Notification.objects.filter(
                recipient_id=user_id, company_slug=company_slug or "",
                actor_id=actor_id, title=title,
                target_type=target_type, target_id=target_id,
                created_at__gte=timezone.now() - timedelta(seconds=dedupe_window_seconds),
        ).exists():
            continue
        prefs = prefs_of(user_id)
        row = Notification.objects.create(
            recipient_id=user_id, company_slug=company_slug or "", event=event,
            title=title, text=text, url=url, target_type=target_type,
            target_id=target_id, actor_id=actor_id,
            actor_avatar_url=actor_avatar_url,
            # Колокольчик выключен — запись создаётся прочитанной и в ленту
            # не попадает (фильтр bell ниже): источник для e-mail/Telegram нужен.
            is_read=not prefs.bell, read_at=None if prefs.bell else timezone.now(),
        )
        rows.append(row)
        if deliver and prefs.email:
            deliveries.append(Delivery.objects.create(notification=row, channel=Channel.EMAIL).id)
        # Telegram получает все события, но только по выбранным разделам
        # получателя и только если чат привязан; ``deliver`` на него не влияет.
        if (prefs.telegram and group_of(event, target_type) not in prefs.telegram_muted
                and telegram.is_linked(user_id)):
            deliveries.append(Delivery.objects.create(notification=row, channel=Channel.TELEGRAM).id)
    transaction.on_commit(lambda: _after_commit(deliveries, rows))
    return [str(r.id) for r in rows]


def unread_pairs(*, target_type: str, target_ids: list[str], recipient_ids: list[int],
                 company_slug: str | None) -> set[tuple[str, int]]:
    """Пары ``(target_id, recipient_id)`` с непрочитанным уведомлением о цели
    в этой компании — дедупликация напоминаний (``tasks.calendar_event_reminder``).
    Компания обязательна: id целей у каждой схемы свои."""
    return set(Notification.objects.filter(
        company_slug=company_slug or "",
        target_type=target_type, target_id__in=[str(i) for i in target_ids],
        recipient_id__in=recipient_ids, is_read=False,
    ).values_list("target_id", "recipient_id"))


def mark_read_for_target(*, event: str, target_type: str, target_id: str,
                         company_slug: str | None, recipient_ids=None,
                         exclude_recipient_ids=()) -> int:
    """Погасить непрочитанные уведомления вида ``event`` о цели в компании.

    ``recipient_ids=None`` — у всех получателей; ``exclude_recipient_ids`` —
    кроме этих (им цель всё ещё актуальна). Возвращает число погашенных."""
    rows = Notification.objects.filter(
        event=event, target_type=target_type or "", target_id=str(target_id or ""),
        company_slug=company_slug or "", is_read=False)
    if recipient_ids is not None:
        rows = rows.filter(recipient_id__in=[int(r) for r in recipient_ids])
    if exclude_recipient_ids:
        rows = rows.exclude(recipient_id__in=[int(r) for r in exclude_recipient_ids])
    return rows.update(is_read=True, read_at=timezone.now())
def _feed_companies(user_id: int, company_slug: str | None) -> list[str]:
    """Компании, чьи уведомления показывает колокольчик этого поддомена.

    БЗО компании может вестись в головном офисе (решение 19.10): его события
    — «заявка вернулась на доработку», «бюджет утверждён» — создаются там.
    Человеку без входа в головной офис больше негде их увидеть, поэтому они
    показываются здесь; у кого вход есть, у того свой колокольчик там, и
    задваивать ленту незачем.
    """
    slugs = [company_slug or ""]
    if company_slug:
        from apps.companies import interface as companies

        host = companies.bpp_data_company(company_slug)
        if host and not companies.user_may_enter_company(user_id, host):
            slugs.append(host)
    return slugs


def _feed(user_id: int, company_slug: str | None):
    rows = Notification.objects.filter(recipient_id=user_id)
    rows = rows.filter(Q(company_slug__in=_feed_companies(user_id, company_slug))
                       | Q(company_slug=""))
    if not prefs_of(user_id).bell:
        return rows.none()
    return rows


def latest(user_id: int, *, company_slug: str | None, limit: int = 50) -> list[dict]:
    return [serialize(r) for r in _feed(user_id, company_slug).order_by("-created_at")[:limit]]


def history(user_id: int, *, company_slug, page=1, limit=25, status="all",
            target_type=None) -> dict:
    feed = _feed(user_id, company_slug)
    rows = feed
    if status == "unread":
        rows = rows.filter(is_read=False)
    elif status == "read":
        rows = rows.filter(is_read=True)
    if target_type:
        rows = rows.filter(target_type=target_type)
    total = rows.count()
    items = rows.order_by("-created_at")[(page - 1) * limit:page * limit]
    return {"items": [serialize(r) for r in items], "total": total, "page": page,
            "pages": (total + limit - 1) // limit if total else 0, "limit": limit,
            "unread_total": feed.filter(is_read=False).count()}


def _own(notification_id: str, user_id: int) -> Notification:
    row = Notification.objects.filter(pk=uuid_or_404(notification_id),
                                      recipient_id=user_id).first()
    if row is None:
        raise Http404("Notification not found")
    return row


def mark_read(notification_id: str, user_id: int) -> None:
    row = _own(notification_id, user_id)
    if not row.is_read:
        row.is_read, row.read_at = True, timezone.now()
        row.save(update_fields=["is_read", "read_at"])


def mark_unread(notification_id: str, user_id: int) -> None:
    row = _own(notification_id, user_id)
    row.is_read, row.read_at = False, None
    row.save(update_fields=["is_read", "read_at"])


def mark_all_read(user_id: int, *, company_slug: str | None) -> None:
    _feed(user_id, company_slug).filter(is_read=False).update(is_read=True,
                                                               read_at=timezone.now())


def delete(notification_id: str, user_id: int) -> None:
    _own(notification_id, user_id).delete()
