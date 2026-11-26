"""Кадровые документы работника в его профиле (24.11): ознакомление.

Работник видит изданные документы о себе — утверждённые приказы, премии,
взыскания, отпуска, командировки, поощрения и графики отпусков, где есть его
строки, — с теми же реквизитами, что в печатной форме
(``hr_doc_print.build_form``), открывает PDF и отмечает «Ознакомлен(а)».
Неознакомленные — первыми.

Только свои данные: сотрудник — из токена (``employee_service.get_my_employee``,
как у остальных ручек ``employees/me``), параметра «чей» нет, чужой или
неизданный документ — 404. В графике отпусков — только его строки; оклад и
суммы — его собственные, поэтому видны без права «Зарплата и премия».
"""
from __future__ import annotations

from apps.hr.models import Employee
from apps.hr.services import acknowledgements as acks
from apps.hr.services import hr_doc_print as printing
from apps.hr.services import hr_documents_service as docs
from apps.hr.services import registration_service as reg_svc

#: Работнику его собственные оклад и суммы видны.
SELF_CTX = docs.Ctx(department_id=None, sees_salary=True, edits_salary=False)
#: Сколько документов отдаётся в профиль (по каждому типу и всего).
LIMIT = 100


def _issued(spec: docs.DocSpec, employee: Employee):
    qs = spec.model.objects.all()
    if spec.key == "vacation-schedules":
        qs = qs.filter(lines__employee=employee).distinct().prefetch_related(
            "lines__employee__position", "lines__employee__department")
    else:
        qs = qs.select_related(*spec.related).filter(employee=employee)
    if spec.subject_type is not None:
        qs = qs.filter(approval_state=acks.APPROVED)
    return qs


def _item(spec: docs.DocSpec, obj, employee: Employee, regs: dict, marks: dict) -> dict:
    form = printing.build_form(spec, obj, SELF_CTX, only_employee=employee.pk)
    registration = regs.get(obj.pk)
    electronic, hr_mark = marks.get(obj.pk, (None, None))
    return {
        "doc": spec.key,
        "id": obj.pk,
        "caption": printing.caption(spec, obj, form, registration),
        "date": docs._main_date(obj, spec.date_field),
        "number": registration.number if registration else None,
        "reg_date": registration.reg_date.isoformat() if registration else None,
        "form": form.as_dict(),
        "acknowledged": acks.mark_out(electronic),
        "hr_mark": acks.mark_out(hr_mark),
        "pending": electronic is None and hr_mark is None,
    }


def _items(spec: docs.DocSpec, objs: list, employee: Employee) -> list[dict]:
    ids = [obj.pk for obj in objs]
    regs = reg_svc.live_map(spec.key, ids)
    marks = acks.own_marks(spec, ids, employee.pk)
    return [_item(spec, obj, employee, regs, marks) for obj in objs]


def list_for(employee: Employee) -> dict:
    items: list[dict] = []
    for spec in docs.SPECS.values():
        objs = list(_issued(spec, employee).order_by(f"-{spec.date_field}", "-id")[:LIMIT])
        if objs:
            items += _items(spec, objs, employee)
    # Сначала свежие, затем неознакомленные наверх (сортировка устойчивая).
    items.sort(key=lambda item: item["date"] or "", reverse=True)
    items.sort(key=lambda item: not item["pending"])
    return {"linked": True, "pending": sum(1 for item in items if item["pending"]),
            "items": items[:LIMIT]}


def _mine(spec: docs.DocSpec, employee: Employee, obj_id: int):
    obj = _issued(spec, employee).filter(pk=obj_id).first()
    if obj is None:
        raise docs.DocError("Документ не найден", 404)
    return obj


def acknowledge(employee: Employee, key: str, obj_id: int, *, user_id: int | None) -> dict:
    spec = docs.spec_of(key)
    obj = _mine(spec, employee, obj_id)
    acks.acknowledge(spec, obj, employee, user_id=user_id)
    return _items(spec, [obj], employee)[0]


def pdf(employee: Employee, key: str, obj_id: int):
    spec = docs.spec_of(key)
    obj = _mine(spec, employee, obj_id)
    marks = {employee.pk: acks.sheet_marks(spec, obj).get(employee.pk, [])}
    return printing.pdf_response(spec, obj, SELF_CTX, marks=marks, only_employee=employee.pk)
