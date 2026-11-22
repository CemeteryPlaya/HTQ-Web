"""Позиции «Начислений»: передача и отзыв (зовут кадры через ``interface``),
начисление, снятие отметки и авансовый отчёт (бухгалтер через ручки).

Правила:

* Документ передаётся по одному поводу один раз, пока позиция не отозвана
  (частичная уникальность ``uq_payroll_item_live_source``); переданный заново
  после отзыва получает новую позицию, журнал старой остаётся.
* Кадры отзывают позицию, пока бухгалтер не отметил «начислено»; начисленную —
  только после того, как бухгалтер снимет отметку (с комментарием).
* Перед «начислено» источник проверяется у соседа: кадровый документ должен
  быть по-прежнему утверждён (``hr.interface.payroll_source_state``).
* Авансовый отчёт — только по командировке и только после отметки о выплате
  аванса.
* Каждое действие — строка журнала ``PayrollEvent``.
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import date
from decimal import Decimal

from django.db import IntegrityError, transaction
from django.db.models import Count, Q, Sum
from django.utils import timezone

from apps.payroll.models import Direction, EventKind, PayrollEvent, PayrollItem, Purpose
from apps.payroll.services.ctx import Ctx
from htqweb.http import ApiError

HANDED = "handed"
ACCRUED = "accrued"
PAGE_LIMIT = 500
EXPORT_LIMIT = 10_000
MONTHS_SHOWN = 24
APPROVED = "approved"

_MONTH_NAMES = ("январь", "февраль", "март", "апрель", "май", "июнь", "июль", "август",
                "сентябрь", "октябрь", "ноябрь", "декабрь")


class PayrollError(ApiError):
    def __init__(self, detail, status: int = 422) -> None:
        super().__init__(detail)
        self.detail = detail
        self.status_code = status


def month_label(month: date) -> str:
    """«ноябрь 2026»."""
    return f"{_MONTH_NAMES[month.month - 1]} {month.year}"


def status_of(item: PayrollItem) -> str:
    return ACCRUED if item.accrued_at else HANDED


def _iso(value) -> str | None:
    return value.isoformat() if value else None


def _money(value) -> str | None:
    return str(value) if value is not None else None


def _names(user_ids) -> dict[int, str]:
    ids = sorted({int(i) for i in user_ids if i})
    if not ids:
        return {}
    from apps.users import interface as users

    return {row["id"]: row.get("full_name") or row.get("username") or ""
            for row in users.get_users_brief(ids)}


def item_out(item: PayrollItem, names: dict[int, str] | None = None) -> dict:
    names = names if names is not None else _names([item.handed_over_by, item.accrued_by])
    return {
        "id": item.pk,
        "source_app": item.source_app, "source_doc": item.source_doc,
        "source_id": item.source_id, "source_url": item.source_url,
        "purpose": item.purpose, "purpose_label": Purpose(item.purpose).label,
        "direction": item.direction, "direction_label": Direction(item.direction).label,
        "employee_id": item.employee_id, "employee_name": item.employee_name,
        "personnel_number": item.personnel_number or None,
        "department_id": item.department_id, "department_name": item.department_name,
        "title": item.title, "reg_number": item.reg_number,
        "amount": _money(item.amount), "month": item.month.isoformat(),
        "month_label": month_label(item.month),
        "status": status_of(item), "comment": item.comment,
        "handed_over_at": _iso(item.handed_over_at), "handed_over_by": item.handed_over_by,
        "handed_over_by_name": names.get(item.handed_over_by or 0, ""),
        "accrued_at": _iso(item.accrued_at), "accrued_by": item.accrued_by,
        "accrued_by_name": names.get(item.accrued_by or 0, ""),
        "actual_amount": _money(item.actual_amount), "report_date": _iso(item.report_date),
        "settlable": item.purpose == Purpose.TRIP_ADVANCE,
    }


def _event(item: PayrollItem, kind: str, user_id: int | None, *, comment: str = "",
           data: dict | None = None) -> None:
    PayrollEvent.objects.create(item=item, kind=kind, actor_id=user_id, comment=comment,
                                data=data or {})


# ── кадры: передать и отозвать (через interface) ────────────────────────────

def _live(source_app: str, source_doc: str, source_id: int, purpose: str | None = None):
    qs = PayrollItem.objects.filter(source_app=source_app, source_doc=source_doc,
                                    source_id=source_id, withdrawn_at__isnull=True)
    return qs.filter(purpose=purpose) if purpose else qs


@transaction.atomic
def hand_over(*, source_app: str, source_doc: str, source_id: int, purpose: str,
              employee: dict, title: str, reg_number: str, source_url: str,
              amount: Decimal | None, month: date, user_id: int | None,
              direction: str = Direction.ACCRUAL, comment: str = "") -> PayrollItem:
    if purpose not in Purpose.values or direction not in Direction.values:
        raise PayrollError("Неизвестный повод или вид позиции")
    month = month.replace(day=1)
    existing = _live(source_app, source_doc, source_id, purpose).select_for_update().first()
    if existing is not None:
        raise PayrollError(f"Документ уже передан в бухгалтерию за {month_label(existing.month)}",
                           409)
    try:
        with transaction.atomic():
            item = PayrollItem.objects.create(
                source_app=source_app, source_doc=source_doc, source_id=source_id,
                purpose=purpose, direction=direction,
                employee_id=employee.get("id"), employee_name=(employee.get("name") or "")[:255],
                personnel_number=(employee.get("personnel_number") or "")[:32],
                department_id=employee.get("department_id"),
                department_name=(employee.get("department_name") or "")[:255],
                title=title[:500], reg_number=(reg_number or "")[:128],
                source_url=(source_url or "")[:255],
                amount=amount if amount is not None and amount > 0 else None,
                month=month, comment=comment, handed_over_by=user_id)
    except IntegrityError:
        raise PayrollError("Документ уже передан в бухгалтерию", 409) from None
    _event(item, EventKind.HANDED_OVER, user_id,
           data={"month": month.isoformat(), "amount": _money(item.amount)})
    return item


@transaction.atomic
def withdraw(*, source_app: str, source_doc: str, source_id: int, purpose: str,
             user_id: int | None) -> PayrollItem:
    item = _live(source_app, source_doc, source_id, purpose).select_for_update().first()
    if item is None:
        raise PayrollError("Документ не передан в бухгалтерию", 409)
    if item.accrued_at:
        raise PayrollError(
            "Бухгалтерия уже начислила по документу — отозвать нельзя. Если начисление "
            "ошибочно, бухгалтер снимет отметку «начислено».", 409)
    item.withdrawn_at = timezone.now()
    item.withdrawn_by = user_id
    item.save(update_fields=["withdrawn_at", "withdrawn_by", "updated_at"])
    _event(item, EventKind.WITHDRAWN, user_id)
    return item


def brief(item: PayrollItem) -> dict:
    """Позиция для соседа: статус документа в бухгалтерии."""
    return {
        "item_id": item.pk, "status": status_of(item), "month": item.month.isoformat(),
        "month_label": month_label(item.month), "amount": _money(item.amount),
        "accrued_at": _iso(item.accrued_at), "actual_amount": _money(item.actual_amount),
    }


def statuses(source_app: str, source_doc: str, ids) -> dict[int, dict[str, dict]]:
    """Действующие позиции документов пачкой: ``{source_id: {повод: позиция}}``."""
    ids = list(ids)
    if not ids:
        return {}
    out: dict[int, dict[str, dict]] = {}
    for item in PayrollItem.objects.filter(source_app=source_app, source_doc=source_doc,
                                           source_id__in=ids, withdrawn_at__isnull=True):
        out.setdefault(item.source_id, {})[item.purpose] = brief(item)
    return out


def source_ids(source_app: str, source_doc: str, status: str, purpose: str | None = None
               ) -> list[int]:
    """Документы с действующей позицией: ``status`` — ``handed``, ``accrued`` или
    ``any``."""
    qs = PayrollItem.objects.filter(source_app=source_app, source_doc=source_doc,
                                    withdrawn_at__isnull=True)
    if purpose:
        qs = qs.filter(purpose=purpose)
    if status == HANDED:
        qs = qs.filter(accrued_at__isnull=True)
    elif status == ACCRUED:
        qs = qs.filter(accrued_at__isnull=False)
    return list(qs.values_list("source_id", flat=True).distinct())


# ── бухгалтер ───────────────────────────────────────────────────────────────

def _scoped(ctx: Ctx, qs):
    if ctx.department_ids is not None:
        qs = qs.filter(department_id__in=ctx.department_ids)
    return qs


def _get(ctx: Ctx, item_id: int, *, lock: bool = False) -> PayrollItem:
    qs = _scoped(ctx, PayrollItem.objects.filter(pk=item_id, withdrawn_at__isnull=True))
    item = (qs.select_for_update() if lock else qs).first()
    if item is None:
        raise PayrollError("Позиция не найдена", 404)
    return item


def _check_source(item: PayrollItem) -> None:
    """Источник по-прежнему утверждён — иначе начислять нельзя."""
    if item.source_app != "hr":
        return
    from apps.hr import interface as hr

    state = hr.payroll_source_state(item.source_doc, item.source_id)
    if state is None:
        raise PayrollError(f"Документ «{item.title}» удалён в кадрах — начислять нельзя", 409)
    if state != APPROVED:
        raise PayrollError(
            f"Документ «{item.title}» больше не утверждён в кадрах — начислять нельзя. "
            f"Уточните у кадровика.", 409)


@transaction.atomic
def accrue(ctx: Ctx, ids: list[int]) -> list[PayrollItem]:
    wanted = sorted(set(ids))
    items = list(_scoped(ctx, PayrollItem.objects.select_for_update()
                         .filter(pk__in=wanted, withdrawn_at__isnull=True)).order_by("id"))
    if len(items) != len(wanted):
        raise PayrollError("Позиция не найдена", 404)
    done = [item.title for item in items if item.accrued_at]
    if done:
        raise PayrollError("Уже отмечено «начислено»: " + "; ".join(done[:5]), 409)
    for item in items:
        _check_source(item)
    now = timezone.now()
    for item in items:
        item.accrued_at = now
        item.accrued_by = ctx.user_id
        item.save(update_fields=["accrued_at", "accrued_by", "updated_at"])
        _event(item, EventKind.ACCRUED, ctx.user_id)
    return items


@transaction.atomic
def unaccrue(ctx: Ctx, item_id: int, *, comment: str) -> PayrollItem:
    item = _get(ctx, item_id, lock=True)
    if not item.accrued_at:
        raise PayrollError("Позиция не отмечена как начисленная", 409)
    item.accrued_at = None
    item.accrued_by = None
    item.save(update_fields=["accrued_at", "accrued_by", "updated_at"])
    _event(item, EventKind.UNACCRUED, ctx.user_id, comment=comment.strip())
    return item


@transaction.atomic
def settle(ctx: Ctx, item_id: int, *, actual_amount: Decimal, report_date: date) -> PayrollItem:
    item = _get(ctx, item_id, lock=True)
    if item.purpose != Purpose.TRIP_ADVANCE:
        raise PayrollError("Авансовый отчёт вносится только по командировке", 409)
    if not item.accrued_at:
        raise PayrollError("Сначала отметьте выплату аванса — «начислено»", 409)
    if report_date > timezone.localdate():
        raise PayrollError("Дата авансового отчёта не может быть в будущем")
    previous = {"actual_amount": _money(item.actual_amount), "report_date": _iso(item.report_date)}
    item.actual_amount = actual_amount
    item.report_date = report_date
    item.save(update_fields=["actual_amount", "report_date", "updated_at"])
    _event(item, EventKind.SETTLED, ctx.user_id,
           data={"actual_amount": _money(actual_amount), "report_date": report_date.isoformat(),
                 "previous": previous})
    return item


# ── реестр ──────────────────────────────────────────────────────────────────

@dataclass(frozen=True)
class Filters:
    #: ``handed`` — ждут начисления, ``accrued`` — начислены, ``all`` — все.
    status: str = HANDED
    month: date | None = None
    purpose: str | None = None
    q: str | None = None


def _filtered(ctx: Ctx, f: Filters):
    qs = _scoped(ctx, PayrollItem.objects.filter(withdrawn_at__isnull=True))
    if f.status == HANDED:
        qs = qs.filter(accrued_at__isnull=True)
    elif f.status == ACCRUED:
        qs = qs.filter(accrued_at__isnull=False)
    if f.month:
        qs = qs.filter(month=f.month.replace(day=1))
    if f.purpose:
        qs = qs.filter(purpose=f.purpose)
    if f.q:
        q = f.q.strip()
        qs = qs.filter(Q(employee_name__icontains=q) | Q(title__icontains=q)
                       | Q(reg_number__icontains=q) | Q(personnel_number__icontains=q))
    return qs


def totals(qs) -> dict:
    """Итоги отбора — SQL по всему отбору, а не по показанным строкам."""
    row = qs.aggregate(
        count=Count("id"),
        accruals=Sum("amount", filter=Q(direction=Direction.ACCRUAL)),
        deductions=Sum("amount", filter=Q(direction=Direction.DEDUCTION)),
        without_amount=Count("id", filter=Q(amount__isnull=True)),
        actual=Sum("actual_amount"),
    )
    return {
        "count": row["count"],
        "accruals": _money(row["accruals"] or Decimal("0")),
        "deductions": _money(row["deductions"] or Decimal("0")),
        "without_amount": row["without_amount"],
        "actual": _money(row["actual"]) if row["actual"] is not None else None,
    }


def months(ctx: Ctx) -> list[dict]:
    """Месяцы с позициями: сколько и на какую сумму ждёт начисления и начислено."""
    rows = (_scoped(ctx, PayrollItem.objects.filter(withdrawn_at__isnull=True))
            .values("month")
            .annotate(handed=Count("id", filter=Q(accrued_at__isnull=True)),
                      accrued=Count("id", filter=Q(accrued_at__isnull=False)),
                      handed_amount=Sum("amount", filter=Q(accrued_at__isnull=True,
                                                           direction=Direction.ACCRUAL)),
                      accrued_amount=Sum("amount", filter=Q(accrued_at__isnull=False,
                                                            direction=Direction.ACCRUAL)))
            .order_by("-month")[:MONTHS_SHOWN])
    return [{
        "month": row["month"].isoformat(), "label": month_label(row["month"]),
        "handed": row["handed"], "accrued": row["accrued"],
        "handed_amount": _money(row["handed_amount"] or Decimal("0")),
        "accrued_amount": _money(row["accrued_amount"] or Decimal("0")),
    } for row in rows]


def _ordered(qs):
    return qs.order_by("-month", "employee_name", "id")


def list_out(ctx: Ctx, f: Filters) -> dict:
    qs = _filtered(ctx, f)
    sums = totals(qs)
    items = list(_ordered(qs)[:PAGE_LIMIT])
    names = _names([user for item in items for user in (item.handed_over_by, item.accrued_by)])
    return {
        "items": [item_out(item, names) for item in items],
        "total": sums["count"], "truncated": sums["count"] > len(items),
        "totals": sums, "months": months(ctx),
        "can_edit": ctx.can("edit"),
    }


def export_rows(ctx: Ctx, f: Filters) -> tuple[list[dict], dict]:
    qs = _filtered(ctx, f)
    sums = totals(qs)
    if sums["count"] > EXPORT_LIMIT:
        raise PayrollError(f"В выгрузке больше {EXPORT_LIMIT} строк — сузьте отбор")
    items = list(_ordered(qs))
    names = _names([user for item in items for user in (item.handed_over_by, item.accrued_by)])
    return [item_out(item, names) for item in items], sums


def detail_out(ctx: Ctx, item_id: int) -> dict:
    item = _get(ctx, item_id)
    events = list(item.events.all())
    names = _names([item.handed_over_by, item.accrued_by, *(e.actor_id for e in events)])
    return {
        **item_out(item, names),
        "events": [{
            "id": event.pk, "kind": event.kind, "kind_label": EventKind(event.kind).label,
            "at": event.at.isoformat(), "actor_id": event.actor_id,
            "actor_name": names.get(event.actor_id or 0, ""),
            "comment": event.comment, "data": event.data,
        } for event in events],
        "can_edit": ctx.can("edit"),
    }
