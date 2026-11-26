"""Модуль «Объекты» (25.11): где работают люди вне центрального офиса.

Сотрудник без объекта (``Employee.site_id`` пуст) работает в ЦО, с объектом —
на объекте проекта, в том числе за границей. Модуль показывает объекты с
численностью, состав объекта, заводит и правит объекты; реестр «Сотрудники»
делится на «ЦО» и «Объекты» (``employee_service.list_employees``,
``placement``).

Справочник объектов один на компанию — ``tasks.Site`` (по нему же планируют
задачи и проекты), поэтому объект читается и пишется через
``tasks.interface``, а люди — из кадров. Модуль «Задачи» у компании выключен
— объектов нет (``available: false``), штатная деградация.

Объект принадлежит «Проектам» (26.11): связь — ``ProjectSite`` доски задач
проекта (``tasks.interface.site_projects``/``set_site_projects``), подпись —
код и название «Проекта» модуля БЗО (``project.interface.project_brief``).
Карточка и список объектов показывают проекты, форма объекта их задаёт,
командировки «с проекта на проект» подписаны кодами проектов объектов.

Права — узел ``hr.sites`` (``access/0035``) проверяет вьюха; область
кадровика (отдел) режет людей и численность, но не сам справочник: объекты
общие, а кто на них работает — кадровые данные.
"""
from __future__ import annotations

from django.db import transaction
from django.db.models import Count
from django.utils import timezone

from apps.core.services import ServiceDisabled
from apps.hr.models import BusinessTrip, Employee, EmployeeStatus
from apps.hr.services import absences as absences_svc
from apps.hr.services import department_service as dept_svc
from apps.tasks import interface as tasks
from htqweb.fallback import fallback
from htqweb.http import ApiError

NODE = "hr.sites"
APPROVED, PENDING = "approved", "pending"
SiteNameTaken = tasks.SiteNameTaken
SiteCodeTaken = tasks.SiteCodeTaken


class SitesError(ApiError):
    def __init__(self, detail: str, status: int = 422) -> None:
        super().__init__(detail)
        self.detail = detail
        self.status_code = status


def _people(access):
    """Действующие сотрудники в области вызывающего (уволенные не считаются)."""
    qs = (Employee.objects.filter(is_deleted=False)
          .exclude(status=EmployeeStatus.TERMINATED))
    if not access.can_read_all:
        qs = qs.filter(department_id=access.department_id) if access.department_id else qs.none()
    return qs


def _trips(access):
    """Командировки на объекты (25.11) людей в области вызывающего: связь ЦО и
    объектов — сотрудник ЦО едет на объект, не меняя места работы."""
    qs = (BusinessTrip.objects.filter(site_id__isnull=False, employee__is_deleted=False)
          .select_related("employee__position", "employee__department"))
    if not access.can_read_all:
        qs = (qs.filter(employee__department_id=access.department_id)
              if access.department_id else qs.none())
    return qs


def _trip_state(trip: BusinessTrip, today) -> str:
    if trip.approval_state != APPROVED:
        return "pending"
    return "now" if trip.date_from <= today else "planned"


def _trip_row(trip: BusinessTrip, today, names: dict[int, str],
              codes: dict[int, list[str]] | None = None) -> dict:
    emp = trip.employee
    codes = codes or {}
    return {
        "id": trip.pk,
        "url": f"/hr/business-trips/{trip.pk}",
        "employee_id": emp.pk,
        "full_name": " ".join(p for p in (emp.last_name, emp.first_name, emp.middle_name) if p),
        "position_title": emp.position.title if emp.position_id else None,
        "department_name": emp.department.name if emp.department_id else None,
        # Откуда едет: объект, где человек работает (пусто — ЦО).
        "home_site_id": emp.site_id,
        "home_site_name": names.get(emp.site_id) if emp.site_id else None,
        # Проекты объектов (26.11): «Экибастуз (П-012) → Аккудук (П-015)».
        "home_projects": codes.get(emp.site_id, []) if emp.site_id else [],
        "to_projects": codes.get(trip.site_id, []) if trip.site_id else [],
        # Куда: объект компании или просто место (``destination``).
        "to_site_id": trip.site_id,
        "destination": trip.destination,
        "date_from": trip.date_from.isoformat(),
        "date_to": trip.date_to.isoformat(),
        "days": (trip.date_to - trip.date_from).days + 1,
        "purpose": trip.purpose,
        "state": _trip_state(trip, today),
    }


def _live(qs, today):
    """Идущие и будущие: утверждённые и те, что на согласовании (черновика для
    объекта ещё нет), по датам."""
    return (qs.filter(date_to__gte=today, approval_state__in=(APPROVED, PENDING))
            .order_by("date_from", "employee__last_name", "id"))


def _project_labels(site_ids=None) -> dict[int, list[dict]]:
    """``{site_id: [{ref, board_id, code, name, label}]}`` — «Проекты»
    объектов. Подпись — «П-015 ЖК Нурлы Жол» из «Проекта»; доска без
    «Проекта» (наследие) — своим названием. Выключенные «Задачи» или
    «Проекты» — пусто (штатная деградация)."""
    try:
        links = tasks.site_projects(site_ids)
    except ServiceDisabled as exc:
        return fallback("hr.sites.projects", {}, reason="модуль «Задачи» выключен — проектов нет",
                        expected=True, exc=exc)
    refs = sorted({p["project_ref"] for rows in links.values() for p in rows if p["project_ref"]})
    briefs: dict = {}
    if refs:
        from apps.project import interface as project

        try:
            briefs = project.project_brief(refs)
        except ServiceDisabled as exc:
            fallback("hr.sites.project_briefs", None, reason="«Проекты» выключены — подписи досок",
                     expected=True, exc=exc)
    out: dict[int, list[dict]] = {}
    for site_id, rows in links.items():
        for row in rows:
            brief = briefs.get(row["project_ref"]) if row["project_ref"] else None
            out.setdefault(site_id, []).append({
                "ref": row["project_ref"], "board_id": row["board_id"],
                "code": brief["code"] if brief else None,
                "name": brief["name"] if brief else row["name"],
                "label": f"{brief['code']} {brief['name']}" if brief else row["name"],
            })
    return out


def _short(projects: list[dict]) -> list[str]:
    """Коды проектов объекта для подписи командировки: «П-015»."""
    return [p["code"] or p["name"] for p in projects]


def project_options(user_id: int) -> dict:
    """«Проекты» для выбора в форме объекта: не в архиве, по коду. У
    компании, чьё БЗО ведётся в другой (решение 19.10), своих «Проектов» нет —
    связать объект не с чем, форма это говорит."""
    from apps.companies import interface as companies
    from apps.project import interface as project
    from htqweb.tenancy.context import current_company_or_none

    slug = current_company_or_none()
    data_company = companies.bpp_data_company(slug) if slug else None
    if data_company:
        name = (companies.get_company(data_company) or {}).get("name") or data_company
        return {"available": False, "items": [],
                "reason": f"«Проекты» компании ведутся в «{name}» — связать объект с ними здесь нельзя."}
    try:
        rows = project.search_projects("", user_id=user_id, only_member=False, limit=500)
    except ServiceDisabled as exc:
        fallback("hr.sites.project_options", None, reason="«Проекты» выключены",
                 expected=True, exc=exc)
        return {"available": False, "items": [], "reason": "Раздел «Проекты» выключен."}
    items = sorted(({"ref": row["id"], "code": row["code"], "name": row["name"],
                     "status": row["status"]} for row in rows), key=lambda row: row["code"])
    return {"available": True, "items": items, "reason": None}


def _set_projects(site_id: int, refs) -> None:
    try:
        tasks.set_site_projects(site_id, refs)
    except ServiceDisabled:
        raise SitesError("Модуль «Задачи» у компании выключен — объектов нет", 503) from None
    except tasks.SiteNotFound:
        raise SitesError("Объект не найден", 404) from None
    except tasks.ProjectLinkFailed as exc:
        raise SitesError(exc.detail, exc.status) from None


def _site_names() -> dict[int, str]:
    try:
        return {card["id"]: card["name"] for card in tasks.site_cards()}
    except ServiceDisabled as exc:
        return fallback("hr.sites.names", {}, reason="модуль «Задачи» выключен — объектов нет",
                        expected=True, exc=exc)


def trips_for(site_id: int, access, today, names: dict[int, str] | None = None,
              codes: dict[int, list[str]] | None = None) -> list[dict]:
    """Кто приехал и приедет на объект в командировку — с других объектов
    (основной случай: проектники ездят с проекта на проект) или из ЦО."""
    names = _site_names() if names is None else names
    return [_trip_row(trip, today, names, codes)
            for trip in _live(_trips(access).filter(site_id=site_id), today)]


def outgoing_for(site_id: int, access, today, names: dict[int, str] | None = None,
                 codes: dict[int, list[str]] | None = None) -> list[dict]:
    """Кто из людей объекта уехал и уедет в командировку — на другой объект
    или в другое место (на свой же объект командировки не бывает)."""
    names = _site_names() if names is None else names
    qs = (BusinessTrip.objects.filter(employee__site_id=site_id, employee__is_deleted=False)
          .exclude(site_id=site_id)
          .select_related("employee__position", "employee__department"))
    if not access.can_read_all:
        qs = (qs.filter(employee__department_id=access.department_id)
              if access.department_id else qs.none())
    return [_trip_row(trip, today, names, codes) for trip in _live(qs, today)]


def _tasks_off(site: str, exc: ServiceDisabled):
    return fallback(site, None, reason="модуль «Задачи» выключен — объектов нет",
                    expected=True, exc=exc)


def overview(access, *, sees_absences: bool = False) -> dict:
    """Все объекты (и закрытые) с численностью и итог «ЦО / на объектах».
    ``on_trip`` — сколько сейчас на объекте командированных (утверждённая
    командировка идёт сегодня); только тому, кто видит отсутствия, иначе
    ``None``."""
    people = _people(access)
    office = people.filter(site_id__isnull=True).count()
    by_site = dict(people.filter(site_id__isnull=False).values_list("site_id")
                   .annotate(n=Count("id")).values_list("site_id", "n"))
    trips: dict[int, int] = {}
    if sees_absences:
        today = timezone.localdate()
        trips = dict(_trips(access).filter(approval_state=APPROVED, date_from__lte=today,
                                           date_to__gte=today)
                     .values_list("site_id").annotate(n=Count("employee_id", distinct=True))
                     .values_list("site_id", "n"))
    on_sites = sum(by_site.values())
    totals = {"office": office, "sites": on_sites, "total": office + on_sites,
              "on_trips": sum(trips.values()) if sees_absences else None}
    try:
        cards = tasks.site_cards()
    except ServiceDisabled as exc:
        _tasks_off("hr.sites.overview", exc)
        return {"available": False, "items": [], "totals": totals}
    projects = _project_labels()
    items = [{**card, "headcount": by_site.get(card["id"], 0),
              "on_trip": trips.get(card["id"], 0) if sees_absences else None,
              "projects": projects.get(card["id"], [])}
             for card in cards]
    return {"available": True, "items": items, "totals": totals}


def _card(site_id: int) -> dict:
    try:
        rows = tasks.site_cards([site_id])
    except ServiceDisabled as exc:
        _tasks_off("hr.sites.card", exc)
        raise SitesError("Модуль «Задачи» у компании выключен — объектов нет", 503) from None
    if not rows:
        raise SitesError("Объект не найден", 404)
    return rows[0]


def detail(site_id: int, access, *, sees_absences: bool) -> dict:
    """Карточка объекта и его люди (в области вызывающего), по ФИО."""
    card = _card(site_id)
    people = list(_people(access).filter(site_id=site_id)
                  .select_related("department", "position")
                  .order_by("last_name", "first_name", "middle_name", "id"))
    today = timezone.localdate()
    out = {
        **card,
        "projects": _project_labels([site_id]).get(site_id, []),
        "headcount": len(people),
        # Командировки с проекта на проект (25.11): кто приехал на объект и кто
        # из его людей уехал — только тому, кто видит отсутствия (узел
        # ``hr.absences``), иначе ``None``.
        "trips": None,
        "outgoing": None,
    }
    absent: dict = {}
    if sees_absences:
        absent = absences_svc.current([e.id for e in people], today)
        names = _site_names()
        codes = {sid: _short(rows) for sid, rows in _project_labels().items()}
        out["trips"] = trips_for(site_id, access, today, names, codes)
        out["outgoing"] = outgoing_for(site_id, access, today, names, codes)
    out["employees"] = [{**dept_svc.serialize_employee(e), "absence": absent.get(e.id)}
                        for e in people]
    return out


def _taken(exc: Exception) -> SitesError:
    if isinstance(exc, SiteNameTaken):
        return SitesError(f"Объект «{exc.site['name']}» уже есть", 409)
    return SitesError(str(exc), 409)


def create(data: dict) -> dict:
    data = dict(data)
    refs = data.pop("project_refs", None) or []
    with transaction.atomic():
        try:
            made = tasks.create_site(**data)
        except ServiceDisabled:
            raise SitesError("Модуль «Задачи» у компании выключен — объектов нет", 503) from None
        except (SiteNameTaken, SiteCodeTaken) as exc:
            raise _taken(exc) from None
        if refs:
            _set_projects(made["id"], refs)
    return {**_card(made["id"]), "projects": _project_labels([made["id"]]).get(made["id"], []),
            "headcount": 0}


def update(site_id: int, changes: dict, access) -> dict:
    """``project_refs`` в ``changes`` — набор «Проектов» целиком (``None`` или
    не прислан — не трогать)."""
    changes = dict(changes)
    refs = changes.pop("project_refs", None)
    with transaction.atomic():
        try:
            if changes:
                tasks.update_site(site_id, changes)
        except ServiceDisabled:
            raise SitesError("Модуль «Задачи» у компании выключен — объектов нет", 503) from None
        except tasks.SiteNotFound:
            raise SitesError("Объект не найден", 404) from None
        except (SiteNameTaken, SiteCodeTaken) as exc:
            raise _taken(exc) from None
        if refs is not None:
            _set_projects(site_id, refs)
    card = _card(site_id)
    return {**card, "projects": _project_labels([site_id]).get(site_id, []),
            "headcount": _people(access).filter(site_id=site_id).count()}
