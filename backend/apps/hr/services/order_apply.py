"""«Применить к карточке» (24.11): утверждённый приказ об увольнении или
переводе переносится в карточку сотрудника одной кнопкой кадровика.

До этого утверждение приказа писало только кадровую историю (решение
заказчика: это единственный автоматический эффект), а карточку правили руками
— и после приказа об увольнении она оставалась «Работает», трудовой договор не
прекращённым, а срок внесения прекращения в ЕСУТД не запускался. Перенос —
ручное действие с предпросмотром, а не эффект согласования, поэтому сторож
``test_only_the_personnel_order_has_an_automatic_effect`` остаётся в силе.

**Увольнение**: статус «Уволен», дата увольнения — дата приказа; действующие
трудовые договоры прекращаются той же датой с основанием «Приказ № … от …»
(или основанием приказа, если номера нет). Дальше реестр ЕСУТД сам показывает
срок внесения прекращения, а личное дело можно закрыть.

**Перевод**: отдел, должность, объект (если указан в приказе) и оклад (если
указан и у кадровика есть право «Зарплата и премия»; без права — предупреждение,
остальное применяется). Если что-то действительно меняется, к последнему
действующему трудовому договору добавляется допсоглашение «Изменение условий»
(25.11): дата подписания — день регистрации приказа (иначе сегодня), с даты
приказа, предмет — что меняется и номер приказа. С него реестр ЕСУТД считает
срок внесения изменений (15 календарных дней). Нет договора — предупреждение.

Каждая правка карточки идёт штатным путём сервиса сотрудника — с проверками и
записью в кадровый журнал изменений. Приказ применяется один раз: повтор — 409.
"""
from __future__ import annotations

from datetime import date, timedelta
from decimal import Decimal

from django.db import transaction
from django.utils import timezone

from apps.hr import schemas
from apps.hr.models import (
    Employee, EmployeeCard, EmployeeStatus, EmploymentContract, PersonnelOrder,
    PersonnelOrderKind,
)
from apps.hr.personnel_file import contracts as contracts_svc
from apps.hr.personnel_file.base import PersonnelFileError
from apps.hr.services import dismissal_handover
from apps.hr.services import employee_card_t2_service as card_t2_svc
from apps.hr.services import employee_service as emp_svc
from apps.hr.services import registration_service as reg_svc
from apps.hr.services import work_sites
from apps.hr.services.hr_documents_service import SPECS, Ctx, DocError, get

#: Что умеет переносить кнопка. Приказ о приёме не переносится: карточку по
#: нему заводят в «Сотрудниках» (имя строкой — не карточка, решение 16.09).
APPLICABLE = (PersonnelOrderKind.DISMISS, PersonnelOrderKind.TRANSFER)


def _ru(day: date | None) -> str:
    return day.strftime("%d.%m.%Y") if day else "—"


def _money(value: Decimal | None) -> str:
    if value is None:
        return "—"
    return f"{value:,.2f}".replace(",", " ").replace(".00", "") + " ₸"


def _site_label(site_id: int | None) -> str:
    if site_id is None:
        return "не указан"
    site = work_sites.brief(site_id)
    if site is None:
        return f"объект #{site_id}"
    return f"{site['name']} ({site['region']})" if site.get("region") else site["name"]


def _blocker(order: PersonnelOrder) -> str | None:
    """Почему приказ нельзя применить сейчас; ``None`` — можно."""
    if order.kind not in APPLICABLE:
        return ("Переносятся приказы о переводе и увольнении. Карточку по приказу "
                "о приёме заводят в «Сотрудниках»")
    if order.employee_id is None:
        return "В приказе не выбран сотрудник"
    if order.approval_state != "approved":
        return "Применить к карточке можно после утверждения приказа"
    if order.kind == PersonnelOrderKind.TRANSFER and order.employee.status == EmployeeStatus.TERMINATED:
        return "Сотрудник уволен — перевод к его карточке не применить"
    return None


def basis_text(order: PersonnelOrder) -> str:
    """Основание прекращения договора: номер приказа, иначе его основание."""
    registration = reg_svc.live("orders", order.pk)
    if registration is not None:
        return f"Приказ {reg_svc.label(registration)}"
    if order.basis:
        return order.basis
    return f"Приказ об увольнении от {_ru(order.effective_date)}"


def _open_contracts(employee: Employee, on: date) -> list[EmploymentContract]:
    """Действующие договоры, которые прекращает увольнение с этой даты."""
    return list(EmploymentContract.objects.filter(
        employee=employee, terminated_at__isnull=True, signed_at__lte=on,
    ).order_by("signed_at", "pk"))


def _contract_label(contract: EmploymentContract) -> str:
    number = f" № {contract.number}" if contract.number else ""
    return f"Трудовой договор{number} от {_ru(contract.signed_at)}"


# ── перевод → допсоглашение к договору (25.11) ──────────────────────────────
#
# Перевод меняет условия трудового договора (должность, место работы, оплату)
# — это допсоглашение, и сведения о нём вносят в ЕСУТД (15 календарных дней,
# ``personnel_file/esutd.py``). Раньше «Применить к карточке» меняло карточку,
# а договор оставался прежним, и срок ЕСУТД не появлялся.

def _amendment_contract(employee: Employee, on: date) -> EmploymentContract | None:
    """Договор, к которому оформляется допсоглашение: последний действующий."""
    contracts = _open_contracts(employee, on)
    return contracts[-1] if contracts else None


def _amendment_signed_at(order: PersonnelOrder) -> date:
    """День подписания допсоглашения: день приказа (регистрации), иначе сегодня
    — от него ЕСУТД считает срок. Кадровик поправит в разделе договора."""
    registration = reg_svc.live("orders", order.pk)
    return registration.reg_date if registration is not None else timezone.localdate()


def _amendment_subject(order: PersonnelOrder, changes: list[dict]) -> str:
    """Предмет допсоглашения — что меняется, словами; суммы оклада нет: предмет
    видят все, кто видит дело, а оклад — только с правом на зарплату."""
    parts = []
    for change in changes:
        if change["field"] == "salary":
            parts.append("оклад")
        else:
            parts.append(f"{change['label'].lower()} — {change['to']}")
    registration = reg_svc.live("orders", order.pk)
    source = f"Приказ {reg_svc.label(registration)}" if registration else "Приказ о переводе"
    return f"Перевод: {'; '.join(parts)}. {source}."


def _card_salary(employee: Employee) -> Decimal | None:
    card = EmployeeCard.objects.filter(employee_id=employee.pk).only("salary").first()
    return card.salary if card else None


def _change(field: str, label: str, old: str, new: str) -> dict:
    return {"field": field, "label": label, "from": old, "to": new}


def _dismissal_tails(employee: Employee, on: date) -> list[str]:
    """Что тянется за увольнением (25.11) — предупреждения, не запреты:
    отпуска и командировки, заходящие за дату увольнения, строки графика
    отпусков после неё и переданное в «Начисления», но не начисленное."""
    from apps.hr.models import BusinessTrip, LeaveRequest, VacationScheduleLine
    from apps.hr.services import hr_documents_service as docs

    out: list[str] = []
    live = ("approved", "pending")
    leaves = LeaveRequest.objects.filter(employee=employee, date_to__gte=on,
                                         approval_state__in=live).order_by("date_from")
    for leave in leaves:
        out.append(f"Отпуск {_ru(leave.date_from)}–{_ru(leave.date_to)} заходит за дату "
                   f"увольнения — отзовите или перенесите его.")
    trips = BusinessTrip.objects.filter(employee=employee, date_to__gte=on,
                                        approval_state__in=live).order_by("date_from")
    for trip in trips:
        out.append(f"Командировка {_ru(trip.date_from)}–{_ru(trip.date_to)} "
                   f"({trip.destination}) заходит за дату увольнения — отмените или "
                   f"сократите её.")
    lines = VacationScheduleLine.objects.filter(employee=employee, date_from__gt=on)
    years = sorted({line.schedule.year for line in lines.select_related("schedule")})
    if years:
        out.append("В графике отпусков на " + ", ".join(f"{y} год" for y in years)
                   + " у сотрудника есть отпуск после даты увольнения.")
    pending = 0
    for key in ("bonuses", "business-trips"):
        spec = docs.SPECS[key]
        ids = list(spec.model.objects.filter(employee=employee).values_list("pk", flat=True))
        statuses = docs._payroll_statuses(spec, ids) or {}
        pending += sum(1 for item in statuses.values() if item.get("status") != "accrued")
    if pending:
        out.append(f"В «Начислениях» не начислено позиций сотрудника: {pending} — "
                   f"проверьте их до окончательного расчёта.")
    return out


def _transfer_changes(order: PersonnelOrder, employee: Employee,
                      ctx: Ctx) -> tuple[list[dict], list[str]]:
    """Что меняет перевод в карточке и предупреждения. Оклад — в списке, если
    отличается и его перенесут (право «Зарплата и премия»); показывать его
    сумму вызывающий решает сам."""
    changes: list[dict] = []
    warnings: list[str] = []
    if employee.department_id != order.department_id:
        changes.append(_change("department", "Отдел", employee.department.name,
                               order.department.name))
    if employee.position_id != order.position_id:
        changes.append(_change("position", "Должность", employee.position.title,
                               order.position.title))
    if order.site_id is not None and employee.site_id != order.site_id:
        changes.append(_change("site", "Объект", _site_label(employee.site_id),
                               _site_label(order.site_id)))
        site = work_sites.brief(order.site_id)
        if site is not None and site["status"] == work_sites.CLOSED:
            # Объект закрыли после приказа (26.11): перевод на него не применится.
            warnings.append(f"{work_sites.closed_detail(site)} Применить перевод не получится — "
                            f"поправьте объект в приказе.")
    if order.salary and order.salary != _card_salary(employee):
        if ctx.edits_salary:
            changes.append(_change("salary", "Оклад", _money(_card_salary(employee)),
                                   _money(order.salary)))
        else:
            warnings.append("Оклад из приказа не перенесётся: нужно право "
                            "«Зарплата и премия». Остальное применится.")
    return changes, warnings


def preview(order_id: int, ctx: Ctx, *, may_apply: bool) -> dict:
    """Что изменит перенос: правки карточки, прекращаемые договоры,
    предупреждения. ``may_apply`` — есть ли у вызывающего право применить."""
    order = get(SPECS["orders"], order_id, ctx)
    blocker = _blocker(order)
    out = {
        "applicable": blocker is None,
        "reason": blocker,
        "applied_at": order.applied_at.isoformat() if order.applied_at else None,
        "changes": [],
        "contracts": [],
        "warnings": [],
        "basis": None,
        # Перевод: допсоглашение, которое оформится к действующему договору.
        "amendment": None,
        # Увольнение сотрудника с учётной записью: с этого дня права его
        # должности и вход в компанию закрываются сами (аудит 25.11,
        # ``hr.interface.dismissal_refusal``).
        "access_closes_on": None,
        # Увольнение: что передать до ухода — роли в кадрах и дела у соседей
        # (задачи, согласования, «Проекты»; ``dismissal_handover``, 26.11).
        "handover": [],
        "can_apply": False,
    }
    if blocker is not None or order.applied_at is not None:
        return out

    employee = order.employee
    if order.kind == PersonnelOrderKind.TRANSFER:
        changes, warnings = _transfer_changes(order, employee, ctx)
        out["changes"] += [c for c in changes if c["field"] != "salary" or ctx.sees_salary]
        out["warnings"] += warnings
        if changes:
            contract = _amendment_contract(employee, order.effective_date)
            if contract is not None:
                out["amendment"] = {
                    "contract_id": contract.pk,
                    "contract_label": _contract_label(contract),
                    "signed_at": _amendment_signed_at(order).isoformat(),
                    "effective_date": order.effective_date.isoformat(),
                    "subject": _amendment_subject(order, changes),
                }
            else:
                out["warnings"].append(
                    "Действующего трудового договора в личном деле нет — допсоглашение о "
                    "переводе не оформится, и срок ЕСУТД по изменению не появится. Внесите "
                    "договор в разделе «Трудовой договор».")
    else:
        if employee.status != EmployeeStatus.TERMINATED:
            out["changes"].append(_change("status", "Статус", EmployeeStatus(employee.status).label,
                                          EmployeeStatus.TERMINATED.label))
        if employee.termination_date != order.effective_date:
            out["changes"].append(_change("termination_date", "Дата увольнения",
                                          _ru(employee.termination_date), _ru(order.effective_date)))
        out["basis"] = basis_text(order)
        contracts = _open_contracts(employee, order.effective_date)
        out["contracts"] = [{"id": c.pk, "label": _contract_label(c),
                             "terminated_at": order.effective_date.isoformat()} for c in contracts]
        if not contracts:
            out["warnings"].append(
                "Действующего трудового договора в личном деле нет — прекращать нечего. "
                "Если договор есть на бумаге, внесите его в разделе «Трудовой договор», "
                "иначе срок ЕСУТД по прекращению не появится.")
        out["warnings"] += _dismissal_tails(employee, order.effective_date)
        out["handover"] = dismissal_handover.warnings(employee, order.effective_date)
        if employee.user_id is not None:
            out["access_closes_on"] = (order.effective_date + timedelta(days=1)).isoformat()
    if not out["changes"] and not out["contracts"]:
        out["warnings"].append("Карточка уже соответствует приказу — применение только "
                               "отметит приказ перенесённым.")
    out["can_apply"] = may_apply
    return out


@transaction.atomic
def link_hire(order_id: int, ctx: Ctx, *, employee_id: int) -> PersonnelOrder:
    """Связать приказ о приёме кандидата с карточкой, заведённой после него
    (25.11). Без связи утверждённый приказ остаётся «на имени строкой»: нет
    записи в кадровой истории, его не засчитать в личное дело и не дать на
    ознакомление, а исправить приказ после утверждения уже нельзя.

    Связь — тот же факт, что и выбор сотрудника в черновике, поэтому
    утверждённому приказу пишется его обычная запись в кадровой истории
    (``approval_hooks._personnel_order_on_approved``, повтор безопасен), а
    записи журнала регистрации получают сотрудника."""
    from apps.hr.approval_hooks import _personnel_order_on_approved
    from apps.hr.models import DocRegistration

    order = get(SPECS["orders"], order_id, ctx, lock=True)
    if order.kind != PersonnelOrderKind.HIRE:
        raise DocError("Связать с карточкой можно приказ о приёме", 409)
    if order.employee_id is not None:
        raise DocError("Приказ уже связан с карточкой сотрудника", 409)
    employee = Employee.objects.filter(pk=employee_id, is_deleted=False).first()
    if employee is None:
        raise DocError("Сотрудник не найден", 422)
    if not ctx.sees_department(employee.department_id):
        raise DocError("Сотрудник вне вашей области (другой отдел)", 403)
    order.employee = employee
    order.save(update_fields=["employee", "updated_at"])
    DocRegistration.objects.filter(doc="orders", object_id=order.pk).update(employee=employee)
    if order.approval_state == "approved":
        _personnel_order_on_approved(order.pk)
    return order


@transaction.atomic
def apply(order_id: int, ctx: Ctx, access, *, user_id: int) -> PersonnelOrder:
    """Перенести приказ в карточку; ``access`` — права вызывающего (оклад
    пишется только с правом «Зарплата и премия»)."""
    order = get(SPECS["orders"], order_id, ctx, lock=True)
    blocker = _blocker(order)
    if blocker is not None:
        raise DocError(blocker, 409)
    if order.applied_at is not None:
        raise DocError("Приказ уже применён к карточке", 409)

    employee = order.employee
    try:
        if order.kind == PersonnelOrderKind.TRANSFER:
            changes, _warnings = _transfer_changes(order, employee, ctx)
            fields: dict = {"department_id": order.department_id, "position_id": order.position_id}
            if order.site_id is not None:
                fields["site_id"] = order.site_id
            emp_svc.update_employee(employee.pk, schemas.EmployeeUpdate(**fields),
                                    changed_by_id=user_id)
            if order.salary and ctx.edits_salary and order.salary != _card_salary(employee):
                card_t2_svc.upsert(employee.pk, {"financial": {"salary": order.salary}}, access)
            contract = _amendment_contract(employee, order.effective_date) if changes else None
            if contract is not None:
                try:
                    contracts_svc.add_amendment(employee, contract.pk, {
                        "kind": "change",
                        "signed_at": _amendment_signed_at(order),
                        "effective_date": order.effective_date,
                        "subject": _amendment_subject(order, changes),
                    })
                except PersonnelFileError as exc:
                    raise DocError(f"Допсоглашение к договору: {exc.detail}", exc.status) from None
        else:
            emp_svc.update_employee(
                employee.pk,
                schemas.EmployeeUpdate(status=EmployeeStatus.TERMINATED.value,
                                       termination_date=order.effective_date),
                changed_by_id=user_id)
            basis = basis_text(order)[:255]
            for contract in _open_contracts(employee, order.effective_date):
                try:
                    contracts_svc.update(employee, contract.pk, {
                        "terminated_at": order.effective_date, "termination_basis": basis,
                    })
                except PersonnelFileError as exc:
                    raise DocError(f"{_contract_label(contract)}: {exc.detail}", exc.status) from None
    except emp_svc.SiteNotFound:
        raise DocError("Объекта из приказа больше нет — поправьте приказ", 409) from None
    except emp_svc.SiteClosed as exc:
        raise DocError(f"{exc.detail} Приказ — с прежним объектом: поправьте его.", 409) from None
    except (emp_svc.DepartmentNotFound, emp_svc.PositionNotFound):
        raise DocError("Отдела или должности из приказа больше нет — поправьте приказ", 409) from None
    except PermissionError as exc:
        raise DocError(str(exc), 403) from None

    order.applied_at = timezone.now()
    order.applied_by_id = user_id
    order.save(update_fields=["applied_at", "applied_by_id", "updated_at"])
    return order
