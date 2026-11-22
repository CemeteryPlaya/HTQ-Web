"""Права рекрутинга: узел ``hr.recruitment`` и область отдела вызывающего.

Узел (``access/0034``): ``hr-junior`` смотрит, ``hr-middle``/``hr-senior``
ведут подбор, ``hr-lead`` ещё удаляет анкеты и задаёт настройки. Область
режет выборки по отделу вакансии, как в остальных кадровых реестрах:
«вся компания» — любые, «отдел» — только свой.

Руководитель, поставивший заявку, и рекрутер-исполнитель задачи видят ход
подбора на карточке задачи (``card``) без узла — это их заявка.
"""

from __future__ import annotations

from dataclasses import dataclass

from apps.hr import rbac
from apps.hr.models import Employee
from htqweb.http import ApiError
from htqweb.tenancy.context import current_company_or_none

NODE = "hr.recruitment"
EMPLOYEES_NODE = "hr.employees"
ALL_FLAGS = frozenset({"view", "create", "edit", "delete"})


class RecruitmentError(ApiError):
    def __init__(self, detail, status: int = 409) -> None:
        super().__init__(detail)
        self.detail = detail
        self.status_code = status


@dataclass(frozen=True)
class Ctx:
    """Что вызывающему можно в рекрутинге — на время запроса."""

    user_id: int | None
    flags: frozenset[str]
    #: ``None`` — вся компания; иначе отдел области (``-1`` — ни одного).
    department_id: int | None
    #: Может ли завести карточку сотрудника (``hr.employees: create``).
    creates_employees: bool = False

    def can(self, flag: str) -> bool:
        return flag in self.flags

    def sees_department(self, department_id: int | None) -> bool:
        return self.department_id is None or department_id == self.department_id

    def require(self, flag: str) -> None:
        if flag not in self.flags:
            raise RecruitmentError(_DENIED[flag], status=403)


_DENIED = {
    "view": "Раздел «Рекрутинг» открыт кадровикам с правом «Подбор»",
    "create": "Заводить кандидатов может кадровик с правом «Подбор: правка»",
    "edit": "Вести подбор может кадровик с правом «Подбор: правка»",
    "delete": "Удалять анкеты и менять настройки может руководитель кадровой службы",
}


def _ctx(access: rbac.NodeAccess, token) -> Ctx:
    if getattr(token, "is_superuser", False):
        return Ctx(user_id=getattr(token, "user_id", None), flags=ALL_FLAGS,
                   department_id=None, creates_employees=True)
    kind, scope_id = access.scope
    department_id = None if kind == rbac.COMPANY_SCOPE else (
        scope_id if kind == rbac.DEPARTMENT_SCOPE and scope_id is not None else -1)
    return Ctx(user_id=getattr(token, "user_id", None),
               flags=frozenset(access.flags_for(NODE)),
               department_id=department_id,
               creates_employees="create" in access.flags_for(EMPLOYEES_NODE))


def from_request(request) -> Ctx:
    return _ctx(rbac.resolve(request), request.token)


def from_token(token) -> Ctx | None:
    """Для блоков карточки задачи: запроса кадров нет, есть токен из задач."""
    if token is None:
        return None
    return _ctx(rbac.NodeAccess(token, current_company_or_none()), token)


def names(user_ids) -> dict[int, str]:
    """ФИО по учёткам: из кадровых карточек компании, иначе из учётки."""
    ids = {uid for uid in user_ids if uid}
    if not ids:
        return {}
    out: dict[int, str] = {}
    for row in (Employee.objects.filter(user_id__in=ids, is_deleted=False)
                .values("user_id", "last_name", "first_name", "middle_name")):
        out[row["user_id"]] = " ".join(
            p for p in (row["last_name"], row["first_name"], row["middle_name"]) if p)
    missing = ids - set(out)
    if missing:
        from apps.core.services import ServiceDisabled
        from apps.users import interface as users
        from htqweb.fallback import fallback

        try:
            out.update({row["id"]: row["full_name"] for row in users.get_users_brief(missing)})
        except ServiceDisabled as exc:
            fallback("hr.recruitment.user_names", None,
                     reason="users выключен — имена учёток без карточки не показаны",
                     expected=True, exc=exc)
    return out
