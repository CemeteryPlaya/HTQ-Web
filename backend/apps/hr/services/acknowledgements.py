"""Ознакомление работника с кадровыми документами (24.11, пункт 2 плана
доработок «Кадровых документов»).

Документ издан (согласуемый — утверждён, поощрение — всегда) — с ним знакомят
работника документа, а с графиком отпусков — всех, кто в нём есть; приказ о
приёме кандидата без карточки знакомить некого. Отметки (``DocAcknowledgement``):

* **«в системе»** ставит сам работник в профиле (``my_hr_documents``). Это
  факт «видел документ», а не подпись;
* **отметку кадровика** — подпись на бумаге, отказ от подписи, копия заказным
  письмом — ставит тот, кто ведёт документы типа (``edit`` на узле). Она и
  закрывает «под роспись»; новая отметка кадровика заменяет прежнюю.

Срок «под роспись» закон называет только для приказа о дисциплинарном
взыскании: три рабочих дня со дня издания, отказ — запись в акте, лично
нельзя — копия заказным письмом (ТК РК ст. 65 п. 5; сверено 25.11 по
kodeksy-kz.com, редакция «проверено 17.11.2026», и pavlodar.com). День
издания — дата регистрации приказа; срок идёт со следующего дня, рабочие
дни — производственный календарь (``refdata``), как у сроков ЕСУТД. У
приказа о приёме срока в действующем кодексе нет (ст. 34 — только «оформляется
актом работодателя»), поэтому другим типам срок не ставится.

«Напомнить» шлёт неознакомленным работникам с учётной записью уведомление
центра (колокольчик, почта, Telegram — по их выбору) со ссылкой в профиль.
"""
from __future__ import annotations

from datetime import date, timedelta

from django.db import transaction
from django.utils import timezone

from apps.core.services import ServiceDisabled
from apps.hr.models import ACK_HR_METHODS, AckMethod, DocAcknowledgement, Employee
from apps.hr.services import hr_doc_print as printing
from apps.hr.services import registration_service as reg_svc
from apps.hr.services.hr_documents_service import Ctx, DocError, DocSpec, get as get_doc
from apps.refdata import interface as refdata
from apps.users import interface as users
from htqweb.fallback import fallback
from htqweb.tenancy.context import current_company_or_none

APPROVED = "approved"
#: Срок ознакомления «под роспись», рабочих дней со дня издания (ТК РК ст. 65 п. 5).
DEADLINE_DAYS = {"reprimands": 3}
DEADLINE_RULE = "ТК РК ст. 65 п. 5: под роспись в течение трёх рабочих дней со дня издания"
#: Событие центра уведомлений «ознакомьтесь с документом».
EVENT = "hr.document_ack"
#: Повтор «Напомнить» в течение часа второго уведомления не порождает.
REMIND_DEDUPE_SECONDS = 3600


def issued(spec: DocSpec, obj) -> bool:
    """Издан ли документ: согласуемый — утверждён; поощрение не согласуется."""
    return spec.subject_type is None or obj.approval_state == APPROVED


def persons(spec: DocSpec, obj) -> list[Employee]:
    """Кого знакомить: работника документа, у графика — всех из его строк."""
    if spec.key == "vacation-schedules":
        found: dict[int, Employee] = {}
        for line in obj.lines.all():
            found.setdefault(line.employee_id, line.employee)
        return sorted(found.values(),
                      key=lambda e: (e.last_name, e.first_name, e.middle_name or "", e.pk))
    if getattr(obj, "employee_id", None) is None:
        return []  # приказ о приёме кандидата, у которого ещё нет карточки
    return [obj.employee]


def _person_ids(spec: DocSpec, obj) -> set[int]:
    """То же, что ``persons``, но без чтения карточек — для реестра."""
    if spec.key == "vacation-schedules":
        return {line.employee_id for line in obj.lines.all()}
    employee_id = getattr(obj, "employee_id", None)
    return {employee_id} if employee_id is not None else set()


def _fio(employee: Employee) -> str:
    return " ".join(p for p in (employee.last_name, employee.first_name, employee.middle_name) if p)


def _marks(doc: str, ids) -> dict[int, dict[int, list[DocAcknowledgement]]]:
    """``{id документа: {id сотрудника: [отметки по дате]}}`` одним запросом."""
    found: dict[int, dict[int, list[DocAcknowledgement]]] = {}
    for mark in (DocAcknowledgement.objects.filter(doc=doc, object_id__in=list(ids))
                 .order_by("on", "id")):
        found.setdefault(mark.object_id, {}).setdefault(mark.employee_id, []).append(mark)
    return found


def _d(day: date | None) -> str:
    return day.strftime("%d.%m.%Y") if day else ""


def mark_text(mark: DocAcknowledgement) -> str:
    """Отметка строкой — для листа ознакомления в печати."""
    if mark.method == AckMethod.ELECTRONIC:
        return f"ознакомлен(а) в системе {_d(mark.on)}"
    return f"{AckMethod(mark.method).label.lower()}: {_d(mark.on)}"


def sheet_marks(spec: DocSpec, obj) -> dict[int, list[str]]:
    """Отметки для листа ознакомления печатной формы."""
    return {employee_id: [mark_text(m) for m in marks]
            for employee_id, marks in _marks(spec.key, [obj.pk]).get(obj.pk, {}).items()}


def _mark_out(mark: DocAcknowledgement | None, names: dict[int, str]) -> dict | None:
    if mark is None:
        return None
    return {
        "method": mark.method,
        "label": AckMethod(mark.method).label,
        "on": mark.on.isoformat(),
        "note": mark.note,
        "recorded_by_name": names.get(mark.recorded_by) if mark.recorded_by else None,
    }


def _split(marks: list[DocAcknowledgement]):
    electronic = next((m for m in marks if m.method == AckMethod.ELECTRONIC), None)
    hr = next((m for m in reversed(marks) if m.method != AckMethod.ELECTRONIC), None)
    return electronic, hr


def deadline(spec: DocSpec, issued_on: date | None) -> date | None:
    """Последний день срока «под роспись»; ``None`` — у типа срока нет или
    документ не зарегистрирован (день издания неизвестен)."""
    days = DEADLINE_DAYS.get(spec.key)
    if not days or issued_on is None:
        return None
    try:
        return refdata.add_working_days(issued_on + timedelta(days=1), days)
    except ServiceDisabled as exc:
        return fallback("hr.acknowledgements.deadline_no_calendar", None, expected=True, exc=exc,
                        reason="справочники выключены — срок ознакомления не посчитан")


def _user_names(ids) -> dict[int, str]:
    ids = {i for i in ids if i}
    if not ids:
        return {}
    try:
        return {row["id"]: row["full_name"] for row in users.get_users_brief(ids)}
    except ServiceDisabled as exc:
        return fallback("hr.acknowledgements.user_names_disabled", {}, expected=True, exc=exc,
                        reason="учётные записи выключены — отметки без имени кадровика")


def summary(spec: DocSpec, obj, *, today: date | None = None) -> dict:
    """Ознакомление по документу — для карточки документа у кадровика."""
    today = today or timezone.localdate()
    registration = reg_svc.live(spec.key, obj.pk)
    issued_on = registration.reg_date if registration else None
    due = deadline(spec, issued_on)
    base = {
        "deadline": due.isoformat() if due else None,
        "deadline_rule": DEADLINE_RULE if spec.key in DEADLINE_DAYS else None,
        # Срок считается со дня издания — с даты регистрации приказа.
        "needs_registration": spec.key in DEADLINE_DAYS and issued_on is None,
    }
    if not issued(spec, obj):
        return {**base, "available": False, "reason": "not_issued", "persons": [],
                "done": 0, "total": 0}
    people = persons(spec, obj)
    marks = _marks(spec.key, [obj.pk]).get(obj.pk, {})
    names = _user_names(m.recorded_by for own in marks.values() for m in own)
    rows = []
    for employee in people:
        electronic, hr = _split(marks.get(employee.pk, []))
        rows.append({
            "employee_id": employee.pk,
            "name": _fio(employee),
            "has_account": employee.user_id is not None,
            "electronic": _mark_out(electronic, names),
            "hr_mark": _mark_out(hr, names),
            "acknowledged": electronic is not None or hr is not None,
            # Отметка «в системе» — не подпись: срок закрывает отметка кадровика.
            "overdue": due is not None and today > due and hr is None,
        })
    return {
        **base,
        "available": bool(rows),
        "reason": None if rows else ("no_lines" if spec.key == "vacation-schedules"
                                     else "no_employee"),
        "persons": rows,
        "done": sum(1 for row in rows if row["acknowledged"]),
        "total": len(rows),
    }


def counts(spec: DocSpec, objs) -> dict[int, dict]:
    """``{id: {done, total}}`` изданных документов страницы реестра одним
    запросом отметок; неизданных и документов без работника в ответе нет."""
    people = {obj.pk: _person_ids(spec, obj) for obj in objs if issued(spec, obj)}
    people = {pk: ids for pk, ids in people.items() if ids}
    if not people:
        return {}
    marked: dict[int, set[int]] = {}
    for object_id, employee_id in (DocAcknowledgement.objects
                                   .filter(doc=spec.key, object_id__in=list(people))
                                   .values_list("object_id", "employee_id").distinct()):
        marked.setdefault(object_id, set()).add(employee_id)
    return {pk: {"done": len(ids & marked.get(pk, set())), "total": len(ids)}
            for pk, ids in people.items()}


# ── действия кадровика ──────────────────────────────────────────────────────

def _issued_doc(spec: DocSpec, obj_id: int, ctx: Ctx):
    obj = get_doc(spec, obj_id, ctx, lock=True)
    if not issued(spec, obj):
        raise DocError("Знакомят с утверждённым документом — этот ещё не утверждён", 409)
    return obj


def _person(spec: DocSpec, obj, employee_id: int, ctx: Ctx) -> Employee:
    employee = next((e for e in persons(spec, obj) if e.pk == employee_id), None)
    if employee is None:
        raise DocError("Этого работника в документе нет", 422)
    if not ctx.sees_department(employee.department_id):
        raise DocError("Работник вне вашей области (другой отдел)", 403)
    return employee


@transaction.atomic
def set_mark(spec: DocSpec, obj_id: int, ctx: Ctx, *, employee_id: int, method: str,
             on: date, note: str, user_id: int | None) -> dict:
    """Отметка кадровика: подпись на бумаге, отказ, письмо. Заменяет прежнюю
    отметку кадровика этого работника; отметку «в системе» не трогает."""
    if method not in ACK_HR_METHODS:
        raise DocError("Кадровик отмечает подпись на бумаге, отказ от подписи или письмо", 422)
    if on > timezone.localdate():
        raise DocError("Дата ознакомления не может быть в будущем", 422)
    obj = _issued_doc(spec, obj_id, ctx)
    employee = _person(spec, obj, employee_id, ctx)
    DocAcknowledgement.objects.filter(doc=spec.key, object_id=obj.pk, employee=employee,
                                      method__in=ACK_HR_METHODS).delete()
    DocAcknowledgement.objects.create(doc=spec.key, object_id=obj.pk, employee=employee,
                                      method=method, on=on, note=note.strip(),
                                      recorded_by=user_id)
    return summary(spec, obj)


@transaction.atomic
def remove_mark(spec: DocSpec, obj_id: int, ctx: Ctx, *, employee_id: int) -> dict:
    """Снять отметку кадровика (ошиблись работником или датой). Отметку,
    которую работник поставил сам, кадровик не снимает."""
    obj = _issued_doc(spec, obj_id, ctx)
    employee = _person(spec, obj, employee_id, ctx)
    removed, _ = DocAcknowledgement.objects.filter(
        doc=spec.key, object_id=obj.pk, employee=employee, method__in=ACK_HR_METHODS).delete()
    if not removed:
        raise DocError("Отметки кадровика у этого работника нет", 404)
    return summary(spec, obj)


def remind(spec: DocSpec, obj_id: int, ctx: Ctx, *, actor_id: int | None) -> dict:
    """Уведомить неознакомленных работников с учётной записью. Центр
    уведомлений выключен — 503 ``ServiceDisabled``: напоминание — явное
    действие, молча его не выполнить хуже, чем отказать."""
    from apps.notifications import interface as notifications

    obj = get_doc(spec, obj_id, ctx)
    title = printing.caption(spec, obj)
    current = summary(spec, obj)
    if not current["available"]:
        raise DocError("Знакомить с этим документом некого или он ещё не утверждён", 409)
    pending = [row for row in current["persons"] if not row["acknowledged"]]
    by_id = {e.pk: e for e in persons(spec, obj)}
    recipients = sorted({by_id[row["employee_id"]].user_id for row in pending
                         if row["has_account"] and ctx.sees_department(
                             by_id[row["employee_id"]].department_id)})
    if recipients:
        with transaction.atomic():
            notifications.notify(
                recipients=recipients, event=EVENT, title=f"Ознакомьтесь: {title}",
                text="Откройте документ в своём профиле и отметьте, что ознакомлены.",
                url=f"/myprofile?hr-doc={spec.key}:{obj.pk}",
                company_slug=current_company_or_none(), target_type=f"hr.doc.{spec.key}",
                target_id=str(obj.pk), actor_id=actor_id,
                dedupe_window_seconds=REMIND_DEDUPE_SECONDS)
    return {**current, "reminded": len(recipients),
            "without_account": sum(1 for row in pending if not row["has_account"])}


# ── работник ────────────────────────────────────────────────────────────────

def acknowledge(spec: DocSpec, obj, employee: Employee, *, user_id: int | None) -> None:
    """Отметка «в системе» от самого работника; повтор — без изменений."""
    DocAcknowledgement.objects.get_or_create(
        doc=spec.key, object_id=obj.pk, employee=employee, method=AckMethod.ELECTRONIC,
        defaults={"on": timezone.localdate(), "recorded_by": user_id})


def own_marks(spec: DocSpec, ids, employee_id: int) -> dict[int, tuple]:
    """``{id документа: (отметка «в системе», отметка кадровика)}`` работника."""
    marks = _marks(spec.key, ids)
    return {object_id: _split(by_employee.get(employee_id, []))
            for object_id, by_employee in marks.items()}


def mark_out(mark: DocAcknowledgement | None) -> dict | None:
    """Отметка для профиля работника — без имени кадровика."""
    out = _mark_out(mark, {})
    if out is not None:
        del out["recorded_by_name"]
    return out
