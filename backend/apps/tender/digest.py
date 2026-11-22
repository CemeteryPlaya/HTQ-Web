"""Раздел ежедневной сводки «Тендеры ждут вашего решения» (T4.3).

Источник центра уведомлений (``notifications.interface.register_digest_source``),
как ``apps/bpp/digest.py``: регистрирует его ``TenderConfig.ready()``, центр о
модуле не знает. Тенантный — тендеры лежат в схеме компании; ссылку на
поддомен компании достраивает сводка, здесь путь относительный.

Ждут закупщика — автора тендера:

- «Приём» и ответили все (срок ещё идёт) — можно вскрыть досрочно;
- «Вскрыт» — выбрать поставщиков; «Возвращён на доработку» — поправить выбор;
- «Выбор утверждён» — передать документы в БЗО.

Выключенный у компании модуль — не сбой источника, а «ждать нечего».
"""

from __future__ import annotations

SOURCE_KEY = "tender.awaiting"
SECTION = "Тендеры ждут вашего решения"
LANDING_URL = "/tender/tenders"

_TITLES = {
    "opened": "вскрыт — выберите поставщиков",
    "rework": "выбор возвращён на доработку",
    "awarded": "выбор утверждён — передайте документы в БЗО",
}


def awaiting_items(user_id: int) -> list[dict]:
    """``[{title, url, since}]`` по тендерам автора, ждущим его действия."""
    from apps.core.services import service_enabled

    if not service_enabled("tender"):
        return []
    from apps.tender.models import Tender, TenderStatus
    from apps.tender.services.tenders import tenders

    items = []
    rows = (Tender.objects.filter(author_id=user_id, status__in=[
        TenderStatus.INTAKE, TenderStatus.OPENED, TenderStatus.REWORK, TenderStatus.AWARDED])
        .order_by("updated_at"))
    for tender in rows:
        if tender.status == TenderStatus.INTAKE:
            if not tenders.everyone_answered(tender):
                continue
            title = "ответили все участники — можно вскрыть"
        else:
            title = _TITLES[tender.status]
        items.append({"title": f"Тендер {tender.number}: {title}",
                      "url": f"/tender/tenders/{tender.pk}",
                      "since": tender.opened_at or tender.updated_at})
    return items


def register() -> None:
    from apps.notifications import interface as notifications

    notifications.register_digest_source(
        SOURCE_KEY, awaiting_items, tenant=True, section=SECTION, landing_url=LANDING_URL)
