"""Celery-задачи тендерного модуля (этап 4: T4.1, T4.3).

- ``send_email`` — отправка письма outbox (``services/mail/outbox.deliver``)
  с повтором: сбой SMTP — пауза 1, 2, 3… минуты, после пятой попытки письмо
  «Не отправлено». Повтор задачи письма не дублирует (шлётся только строка
  «Ожидает отправки», под блокировкой).
- ``intake_tick`` (beat, раз в 5 минут) — закрытие приёма по сроку,
  напоминания поставщикам за сутки, подбор застрявших писем
  (``services/tenders/intake.tick``).
- ``cleanup`` (beat, раз в час) — удаление кодов OTP старше суток.

Первая строка каждой задачи — ``require_service("tender")`` (сторож
``apps/core/tests/test_invariants.py``). ``tender`` — тенантная аппка: задачи
с данными компании — ``@company_task`` (``company_slug`` именованным
аргументом), периодика — «диспетчер + веер» (``htqweb/tenancy/celery.py``).
Веер идёт только по компаниям, где модуль включён (пилот — у холдинга,
T-31): у остальных задача упиралась бы в ``ServiceDisabled`` каждые пять
минут. До первой компании (таблицы модуля в ``public``) диспетчер работает
прямо там. Расписания — миграция ``0011_periodic_tasks`` и реестр
``apps/core/periodic_tasks.py``.
"""

from __future__ import annotations

import logging

from celery import shared_task

from apps.core.services import require_service
from htqweb.tenancy.celery import company_dispatch_task, company_task

logger = logging.getLogger(__name__)

#: Пауза перед повтором — минуты по номеру попытки.
RETRY_STEP_SECONDS = 60


@shared_task(bind=True, name="apps.tender.tasks.send_email", max_retries=10)
@company_task
def send_email(self, *, email_id: str) -> str:
    """Отправить письмо поставщику; сбой SMTP — повтор с паузой."""
    require_service("tender")
    from apps.tender.services.mail import outbox

    try:
        return outbox.deliver(email_id)
    except outbox.RetryLater as exc:
        raise self.retry(exc=exc, countdown=RETRY_STEP_SECONDS * (self.request.retries + 1))


def _fan_out(task, *, label: str) -> dict:
    """Как ``fan_out_to_companies``, но только по компаниям с включённым
    модулем ``tender``; сбой постановки одной компании остальных не держит."""
    from apps.companies.interface import active_company_slugs, module_enabled

    dispatched, failed = [], []
    for slug in active_company_slugs():
        if not module_enabled(slug, "tender")[0]:
            continue
        try:
            task.delay(company_slug=slug)
        except Exception:
            logger.exception("%s: не удалось поставить задачу для company_slug=%s",
                             label, slug)
            failed.append(slug)
        else:
            dispatched.append(slug)
    return {"dispatched": dispatched, "failed": failed}


def _tick() -> dict:
    from apps.tender.services.tenders import intake

    return intake.tick()


@shared_task(name="apps.tender.tasks.intake_tick")
@company_task
def intake_tick() -> dict:
    """Приём по часам у одной компании: закрытие по сроку, напоминания, outbox."""
    require_service("tender")
    return _tick()


@shared_task(name="apps.tender.tasks.intake_tick_dispatch")
@company_dispatch_task
def intake_tick_dispatch() -> dict:
    """Диспетчер: веер ``intake_tick`` по компаниям с модулем."""
    require_service("tender")
    from apps.companies.interface import active_company_slugs

    if not active_company_slugs():
        return {"public": _tick()}
    return _fan_out(intake_tick, label="tender.intake_tick_dispatch")


def _cleanup() -> dict:
    from apps.tender.services.portal import otp

    return {"otp_deleted": otp.purge()}


@shared_task(name="apps.tender.tasks.cleanup")
@company_task
def cleanup() -> dict:
    """Уборка у одной компании: коды OTP старше суток."""
    require_service("tender")
    return _cleanup()


@shared_task(name="apps.tender.tasks.cleanup_dispatch")
@company_dispatch_task
def cleanup_dispatch() -> dict:
    """Диспетчер: веер ``cleanup`` по компаниям с модулем."""
    require_service("tender")
    from apps.companies.interface import active_company_slugs

    if not active_company_slugs():
        return {"public": _cleanup()}
    return _fan_out(cleanup, label="tender.cleanup_dispatch")
