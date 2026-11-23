from celery import shared_task

from apps.core.services import require_service


# ``max_retries=None``: попытки считает сама доставка (``MAX_ATTEMPTS`` и
# отдельный предел ответов 429) и кончает их ``failed``; свой предел Celery
# оборвал бы цепочку раньше, оставив строку ``pending``.
@shared_task(bind=True, max_retries=None, default_retry_delay=60)
def deliver(self, delivery_id: int) -> None:
    require_service("notifications")
    from apps.notifications.services import delivery

    try:
        delivery.deliver(delivery_id)
    except delivery.RetryLater as exc:
        raise self.retry(exc=exc, countdown=exc.countdown or 60 * (self.request.retries + 1))


@shared_task
def send_daily_digest() -> int:
    require_service("notifications")
    from apps.notifications.services import digest

    return digest.send()


@shared_task
def redeliver_pending() -> int:
    """Раз в 5 минут: застрявшие в outbox доставки — снова в очередь (H-01)."""
    require_service("notifications")
    from apps.notifications.services import delivery

    return delivery.redeliver_pending()
