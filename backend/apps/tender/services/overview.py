"""«Обзор» раздела «Тендеры» — стартовая страница по ролям (ревью 22.11, H-22;
образец — ``apps/bpp/services/overview.py``).

Блок — только при праве просмотра его узла: нет права — нет и ключа в ответе
(а не нули). Числа считаются на тех же выборках, что реестры
(``crud.visible``, ``tenders.visible``, очереди ``tenders.queue_filter``),
поэтому число у каждой ссылки обзора совпадает с ``total`` реестра по ней.

«Ждут моего решения» — задачи движка согласования по предметам модуля
(``tender.*``: выбор поставщиков); ссылка — общая очередь ``/signoff``.
"""

from __future__ import annotations

from django.apps import apps as registry
from django.db.models import Count

from apps.core.services import service_enabled
from apps.tender.services.requests import crud
from apps.tender.services.tenders import tenders
from apps.tender.services.tenders.ctx import Ctx

TENDER_SUBJECTS = "tender."


def _by_status(rows) -> dict[str, int]:
    """Число строк по статусу; сортировку снять — иначе она уйдёт в GROUP BY."""
    return dict(rows.order_by().values_list("status").annotate(n=Count("pk")))


def _requests(request) -> dict | None:
    ctx = crud.Ctx.from_request(request)
    if not ctx.can(crud.NODE, "view"):
        return None
    counts = _by_status(crud.visible(ctx))
    return {"total": sum(counts.values()), "by_status": counts,
            "can_create": ctx.can(crud.NODE, "create")}


def _tenders(ctx: Ctx) -> dict | None:
    if not ctx.can(tenders.NODE, "view"):
        return None
    rows = tenders.visible(ctx)
    counts = _by_status(rows)
    return {"total": sum(counts.values()), "by_status": counts,
            "queues": {queue: rows.filter(tenders.queue_filter(queue)).count()
                       for queue in tenders.QUEUES},
            "can_create": ctx.can(tenders.NODE, "create")}


def _approvals(ctx: Ctx) -> dict | None:
    if not (registry.is_installed("apps.signoff") and service_enabled("signoff")):
        return None
    from apps.signoff import interface as signoff

    pending = [row for row in signoff.pending_for_user(ctx.user_id)
               if row["subject_type"].startswith(TENDER_SUBJECTS)]
    return {"pending": len(pending)}


def overview(request) -> dict:
    ctx = Ctx.from_request(request)
    blocks = {"requests": _requests(request), "tenders": _tenders(ctx),
              "approvals": _approvals(ctx)}
    return {key: value for key, value in blocks.items() if value is not None}
