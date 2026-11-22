"""Ручки «Начислений» (``/api/payroll/v1/``) — тонкие: разбор, сервис, ответ.

Все под гейтом модуля ``payroll`` (``api_view(module=…, level=…)``); узел
``payroll.items``: ``view`` — реестр, карточка и выгрузка, ``edit`` — отметки
бухгалтера (начислено, снять отметку, авансовый отчёт). Передают и отзывают
позиции кадры — ручками ``hr`` через ``payroll.interface``.
"""

from __future__ import annotations

from datetime import date

from pydantic import ValidationError

from htqweb.http import api_view, validation_detail

from . import schemas
from .services import export
from .services import items as svc
from .services.ctx import Ctx


def _ctx(request, flag: str = "view") -> Ctx:
    ctx = Ctx.from_request(request)
    if not ctx.can(flag):
        raise svc.PayrollError(f"Missing permission: payroll.items ({flag})", 403)
    return ctx


def _filters(request) -> svc.Filters:
    try:
        query = schemas.PayrollQuery.model_validate(dict(request.GET.items()))
    except ValidationError as exc:
        raise svc.PayrollError(validation_detail(exc), 422) from None
    month = date(int(query.month[:4]), int(query.month[5:7]), 1) if query.month else None
    return svc.Filters(status=query.status, month=month, purpose=query.purpose,
                       q=(query.q or "").strip() or None)


@api_view(methods=("GET",), auth="jwt", module="payroll", level="read")
def items(request):
    return svc.list_out(_ctx(request), _filters(request))


@api_view(methods=("GET",), auth="jwt", module="payroll", level="read")
def items_xlsx(request):
    return export.registry(_ctx(request), _filters(request))


@api_view(methods=("GET",), auth="jwt", module="payroll", level="read")
def item_detail(request, id: int):
    return svc.detail_out(_ctx(request), id)


@api_view(methods=("POST",), auth="jwt", body=schemas.AccrueIn, module="payroll",
          level="write")
def accrue(request, data: schemas.AccrueIn):
    ctx = _ctx(request, "edit")
    done = svc.accrue(ctx, data.ids)
    return {"items": [svc.item_out(item) for item in done]}


@api_view(methods=("POST",), auth="jwt", body=schemas.UnaccrueIn, module="payroll",
          level="write")
def unaccrue(request, id: int, data: schemas.UnaccrueIn):
    ctx = _ctx(request, "edit")
    svc.unaccrue(ctx, id, comment=data.comment)
    return svc.detail_out(ctx, id)


@api_view(methods=("POST",), auth="jwt", body=schemas.SettleIn, module="payroll",
          level="write")
def settle(request, id: int, data: schemas.SettleIn):
    ctx = _ctx(request, "edit")
    svc.settle(ctx, id, actual_amount=data.actual_amount, report_date=data.report_date)
    return svc.detail_out(ctx, id)
