"""Публичный API аппки tasks для ДРУГИХ аппок (контракт PLAN.md §7).

Производитель: Поток B. Прямой импорт ``apps.tasks.models`` /
``apps.tasks.services`` из другой аппки запрещён и ловится
``apps/core/tests/test_app_isolation.py`` — только через этот модуль.

Каждая функция начинается с ``require_service("tasks")``: если аппка
выключена, вызывающий получает ``ServiceDisabled``, который ``api_view``
превращает в 503-конверт, а не в молчаливый неверный ответ. Возвращаются
простые словари, никогда ORM-объекты.

``push_notification`` — то, чем в FastAPI был подписчик
``workers/notify_sync.py``: messenger и email публиковали событие в Redis, а
task-service материализовал его в строку ``Notification``. В монолите шина не
нужна — сосед вызывает эту функцию напрямую, в своей же транзакции. Окно
дедупликации подписчика сохранено (см. докстринг функции), иначе повторная
доставка события породила бы дубли в колокольчике.

Сигнатуры ``get_task_brief``/``get_tasks_brief`` §7 помечал как «по
необходимости» — они реализованы, потому что стоят один запрос, а не потому
что кто-то уже зовёт; ``push_notification`` — реальная потребность Потока A
(messenger, mail), и её форму нужно согласовать при интеграции.
"""
from __future__ import annotations

from datetime import timedelta

from apps.core.services import require_service

_BRIEF_FIELDS = ("id", "key", "summary", "status", "assignee_id",
                 "department_id")

# Паспорт проекта для соседа. ``color`` и ``status`` здесь не украшение:
# договорная карточка рисует проект бейджем, и без них ей пришлось бы либо
# заводить свою палитру (и разъехаться с доской задач), либо ходить за ней
# вторым запросом в чужой HTTP-эндпоинт.
_PROJECT_BRIEF_FIELDS = ("id", "name", "status", "color",
                         "start_date", "end_date")

# Окно, в котором повторное событие с тем же (получатель, цель, актор, verb)
# считается дублем и не создаёт вторую строку. Перенесено из
# services/task/app/workers/notify_sync.py — там оно защищало от повторной
# доставки Redis-сообщения, здесь защищает от повторного вызова соседом
# (ретрай его Celery-задачи, двойной сабмит формы).
_DEDUPE_WINDOW = timedelta(minutes=5)


def get_task_brief(task_id: int) -> dict | None:
    """Минимальная карточка задачи, либо ``None``, если id не резолвится.

    Форма ``{id, key, summary, status, assignee_id, department_id}`` —
    достаточно, чтобы сосед показал задачу в своём списке, и ничего лишнего:
    описание, участники и вложения остаются приватными для домена.
    Мягко удалённые задачи не резолвятся — для соседа их не существует.
    """
    require_service("tasks")
    from .models import Task

    row = (Task.objects.filter(pk=task_id, is_deleted=False)
           .values(*_BRIEF_FIELDS).first())
    return dict(row) if row is not None else None


def open_tasks_of(user_id: int, *, limit: int = 5) -> dict:
    """Открытые задачи, которые человек ведёт: исполнитель (основной или
    соисполнитель) или владелец. ``{count, keys}`` — сколько и ключи первых
    ``limit`` по сроку (без срока — в конце).

    Для предупреждения при увольнении (кадры, 26.11): после увольнения эти
    задачи останутся без того, кто их ведёт. Соисполнители — подзапросом, а
    не join'ом: иначе задача с двумя ролями человека посчиталась бы дважды."""
    require_service("tasks")
    from django.db.models import F, Q

    from .models import TERMINAL_STATUSES, Task, TaskAssignee

    co_assigned = TaskAssignee.objects.filter(user_id=user_id).values("task_id")
    qs = (Task.objects.filter(is_deleted=False)
          .exclude(status__in=list(TERMINAL_STATUSES))
          .filter(Q(assignee_id=user_id) | Q(supervisor_id=user_id) | Q(pk__in=co_assigned)))
    keys = list(qs.order_by(F("due_date").asc(nulls_last=True), "id")
                .values_list("key", flat=True)[:limit])
    return {"count": qs.count(), "keys": keys}


def get_tasks_brief(task_ids: list[int]) -> list[dict]:
    """Пакетный вариант ``get_task_brief`` — один запрос на все id.

    Неизвестные id просто отсутствуют в результате (тот же контракт
    «unknown -> omitted», что у ``apps.users.interface.get_users_brief``).
    """
    require_service("tasks")
    from .models import Task

    return [dict(row) for row in
            Task.objects.filter(pk__in=list(task_ids), is_deleted=False)
            .values(*_BRIEF_FIELDS)]


def get_project_brief(project_id: int) -> dict | None:
    """Паспорт проекта, либо ``None``, если id не резолвится.

    Нужен домену договоров: бюджет заводится «на проект», и до появления
    связи проект жил там отдельной строкой ``Administrator.project_name`` —
    то есть одно и то же название существовало в двух местах и расходилось
    при первой же переименовке.

    Отдаёт ``{id, name, status, color, start_date, end_date}`` — ровно то,
    чем проект ПОДПИСЫВАЮТ. Состав объектов, блоки, задачи и участники
    остаются приватными для домена: соседу нужна ссылка, а не содержимое.
    """
    require_service("tasks")
    from .models import Project

    row = (Project.objects.filter(pk=project_id)
           .values(*_PROJECT_BRIEF_FIELDS).first())
    return dict(row) if row is not None else None


def get_projects_brief(project_ids: list[int]) -> list[dict]:
    """Пакетный вариант ``get_project_brief`` — один запрос на все id.

    Существует ровно ради списков: у договоров есть страница со всеми
    бюджетами, и поштучный ``get_project_brief`` превратил бы её в N+1.
    Неизвестные id просто отсутствуют в результате (тот же контракт
    «unknown -> omitted», что у ``get_tasks_brief``).
    """
    require_service("tasks")
    from .models import Project

    return [dict(row) for row in
            Project.objects.filter(pk__in=list(project_ids))
            .values(*_PROJECT_BRIEF_FIELDS)]


# Объект (площадка) для соседа: чем его подписывают в чужом экране. Кадры
# указывают, на каком объекте работает сотрудник, если не в центральном
# офисе (24.11): проект в Кыргызстане, вахта. Справочник объектов ведёт эта
# аппка, кадрам нужен список, проверка id и создание из карточки.
_SITE_BRIEF_FIELDS = ("id", "name", "region", "status")


class SiteNameTaken(Exception):
    """Объект с таким названием уже есть (``Site.name`` уникален). ``site`` —
    существующий объект в форме ``list_sites_brief``: вызывающий предлагает
    выбрать его, а не заводит второй «Аккудук»."""

    def __init__(self, site: dict) -> None:
        self.site = site
        super().__init__(f"Объект «{site['name']}» уже есть")


def list_sites_brief(site_ids=None) -> list[dict]:
    """Объекты ``{id, name, region, status}`` по названию. ``site_ids`` —
    только эти (неизвестные пропускаются), ``None`` — все, включая закрытые:
    закрытый объект остаётся подписью у тех, кто на нём числится."""
    require_service("tasks")
    from .models import Site

    qs = Site.objects.all()
    if site_ids is not None:
        qs = qs.filter(pk__in=list(site_ids))
    return [dict(row) for row in qs.order_by("name").values(*_SITE_BRIEF_FIELDS)]


class SiteCodeTaken(Exception):
    """Код объекта занят другим объектом (``Site.code`` уникален)."""

    def __init__(self, code: str) -> None:
        self.code = code
        super().__init__(f"Код «{code}» уже занят другим объектом")


class SiteNotFound(Exception):
    pass


class ProjectLinkFailed(Exception):
    """«Проект» нельзя связать с объектом: не найден, в архиве, у него
    перевёрнутые сроки (доску к нему не завести). Текст — для человека."""

    def __init__(self, detail: str, status: int = 409) -> None:
        super().__init__(detail)
        self.detail = detail
        self.status = status


def site_projects(site_ids=None) -> dict[int, list[dict]]:
    """Проекты объектов (26.11, модуль «Объекты»): ``{site_id: [{board_id,
    name, project_ref, is_primary}]}`` — основной первым, дальше по названию.

    Объект принадлежит проекту через ``ProjectSite`` доски задач проекта;
    ``project_ref`` — «Проект» модуля БЗО, к которому заведена доска (пусто у
    досок до связи с «Проектами»)."""
    require_service("tasks")
    from .models import ProjectSite

    qs = ProjectSite.objects.select_related("project")
    if site_ids is not None:
        qs = qs.filter(site_id__in=list(site_ids))
    out: dict[int, list[dict]] = {}
    for link in qs.order_by("-is_primary", "project__name", "id"):
        out.setdefault(link.site_id, []).append({
            "board_id": link.project_id, "name": link.project.name,
            "project_ref": link.project.project_ref or None, "is_primary": link.is_primary,
        })
    return out


def project_sites_by_ref(project_ref: str) -> list[dict]:
    """Объекты «Проекта» модуля БЗО — через его доску задач: ``[{id, name,
    region, status, is_primary}]``, основной первым. Нет доски — пусто.
    Для карточки «Проекта» (26.11): где идут работы и сколько там людей."""
    require_service("tasks")
    from .models import ProjectSite

    rows = (ProjectSite.objects.filter(project__project_ref=str(project_ref))
            .select_related("site").order_by("-is_primary", "site__name"))
    return [{"id": link.site_id, "name": link.site.name, "region": link.site.region,
             "status": link.site.status, "is_primary": link.is_primary} for link in rows]


def set_site_projects(site_id: int, project_refs) -> None:
    """Набор «Проектов» объекта целиком (кадры, модуль «Объекты», 26.11).

    Связь — ``ProjectSite`` доски проекта: у «Проекта» без доски она
    заводится по обычному правилу (``project_link.create_linked``: одна на
    «Проект», зеркальные поля — из него). Связи объекта с досками без
    «Проекта» (наследие до связи) не трогаются — их ведут в «Задачах».
    Объекта нет — ``SiteNotFound``; «Проект» не годится — ``ProjectLinkFailed``."""
    require_service("tasks")
    from django.db import transaction

    from .models import Project, ProjectSite, Site
    from .services import project_link

    if not Site.objects.filter(pk=site_id).exists():
        raise SiteNotFound(site_id)
    refs = list(dict.fromkeys(str(ref) for ref in project_refs if ref))
    with transaction.atomic():
        boards = {board.project_ref: board for board in Project.objects.filter(project_ref__in=refs)}
        for ref in refs:
            if ref not in boards:
                try:
                    boards[ref] = project_link.create_linked({"project_ref": ref})
                except project_link.ProjectLinkError as exc:
                    raise ProjectLinkFailed(str(exc), exc.status) from None
        wanted = {boards[ref].pk for ref in refs}
        (ProjectSite.objects.filter(site_id=site_id).exclude(project_id__in=wanted)
         .exclude(project__project_ref="").delete())
        have = set(ProjectSite.objects.filter(site_id=site_id).values_list("project_id", flat=True))
        for board_id in sorted(wanted - have):
            ProjectSite.objects.create(project_id=board_id, site_id=site_id)


#: Карточка объекта для раздела «Объекты» (кадры, 25.11): чем объект
#: описывают люди, без планировочных полей задач (координаты, цвет, блоки).
_SITE_CARD_FIELDS = ("id", "name", "code", "region", "address", "description", "status")
SITE_STATUSES = ("active", "suspended", "closed")


def _clean(value: str | None) -> str | None:
    return (value or "").strip() or None


def _name_taken(name: str, *, exclude: int | None = None) -> dict | None:
    from .models import Site

    qs = Site.objects.filter(name__iexact=name)
    if exclude is not None:
        qs = qs.exclude(pk=exclude)
    row = qs.values(*_SITE_BRIEF_FIELDS).first()
    return dict(row) if row is not None else None


def _code_taken(code: str | None, *, exclude: int | None = None) -> bool:
    from .models import Site

    if not code:
        return False
    qs = Site.objects.filter(code__iexact=code)
    if exclude is not None:
        qs = qs.exclude(pk=exclude)
    return qs.exists()


def site_cards(site_ids=None) -> list[dict]:
    """Объекты ``{id, name, code, region, address, description, status}`` по
    названию; ``site_ids`` — только эти, ``None`` — все."""
    require_service("tasks")
    from .models import Site

    qs = Site.objects.all()
    if site_ids is not None:
        qs = qs.filter(pk__in=list(site_ids))
    return [dict(row) for row in qs.order_by("name").values(*_SITE_CARD_FIELDS)]


def create_site(*, name: str, region: str | None = None, address: str | None = None,
                code: str | None = None, description: str = "",
                status: str = "active") -> dict:
    """Новый объект — ``{id, name, region, status}``.

    Название сверяется без учёта регистра и краевых пробелов: «аккудук» при
    живом «Аккудук» — тот же объект, и второй сломал бы отчёты по объектам.
    Занятое — ``SiteNameTaken`` с существующим, занятый код — ``SiteCodeTaken``.
    Цвет, координаты и блоки правит администратор задач на странице объектов."""
    require_service("tasks")
    from django.db import IntegrityError, transaction

    from .models import Site

    clean_name = name.strip()
    clean_code = _clean(code)
    taken = _name_taken(clean_name)
    if taken is not None:
        raise SiteNameTaken(taken)
    if _code_taken(clean_code):
        raise SiteCodeTaken(clean_code)
    try:
        with transaction.atomic():
            site = Site.objects.create(
                name=clean_name, code=clean_code, region=_clean(region),
                address=_clean(address), description=(description or "").strip(),
                status=status,
            )
    except IntegrityError:
        # Два одновременных создания: уникальность в БД — по точному имени и коду.
        taken = _name_taken(clean_name)
        if taken is not None:
            raise SiteNameTaken(taken) from None
        if _code_taken(clean_code):
            raise SiteCodeTaken(clean_code) from None
        raise
    return {"id": site.id, "name": site.name, "region": site.region, "status": str(site.status)}


def update_site(site_id: int, changes: dict) -> dict:
    """Правка карточки объекта (название, код, регион, адрес, описание,
    статус) — ответ как у ``site_cards``. Закрывают объект статусом, а не
    удалением: на нём числятся люди и висят задачи. Те же отказы, что у
    создания, плюс ``SiteNotFound``."""
    require_service("tasks")
    from django.db import IntegrityError, transaction

    from .models import Site

    allowed = {key: changes[key] for key in
               ("name", "code", "region", "address", "description", "status") if key in changes}
    with transaction.atomic():
        site = Site.objects.select_for_update().filter(pk=site_id).first()
        if site is None:
            raise SiteNotFound(site_id)
        if "name" in allowed:
            allowed["name"] = (allowed["name"] or "").strip()
            taken = _name_taken(allowed["name"], exclude=site_id)
            if taken is not None:
                raise SiteNameTaken(taken)
        if "code" in allowed:
            allowed["code"] = _clean(allowed["code"])
            if _code_taken(allowed["code"], exclude=site_id):
                raise SiteCodeTaken(allowed["code"])
        for key in ("region", "address"):
            if key in allowed:
                allowed[key] = _clean(allowed[key])
        if "description" in allowed:
            allowed["description"] = (allowed["description"] or "").strip()
        for key, value in allowed.items():
            setattr(site, key, value)
        try:
            with transaction.atomic():
                site.save()
        except IntegrityError:
            if "name" in allowed and _name_taken(allowed["name"], exclude=site_id):
                raise SiteNameTaken(_name_taken(allowed["name"], exclude=site_id)) from None
            raise SiteCodeTaken(allowed.get("code") or "") from None
    return site_cards([site_id])[0]


def find_project_by_name(name: str) -> dict | None:
    """Проект по ТОЧНОМУ названию, либо ``None``.

    ``Project.name`` уникален, поэтому поиск однозначен. Функция нужна для
    сшивания уже существующих данных: в договорах проект годами хранился
    строкой, и связать старые записи можно только по названию. Для нового
    ввода она не нужна — там выбирают из списка и присылают id.

    Регистр и краевые пробелы не игнорируются намеренно: «похоже совпало» —
    худший исход для связи, которая потом определяет бюджет проекта.
    """
    require_service("tasks")
    from .models import Project

    row = (Project.objects.filter(name=name)
           .values(*_PROJECT_BRIEF_FIELDS).first())
    return dict(row) if row is not None else None


def projects_without_ref() -> list[dict]:
    """Доски без ссылки на «Проект» БЗО — для ``project_link_tasks``.

    Поля доски — в словаре «Проекта» (``name``, ``status`` — ``active`` /
    ``closed`` / ``archived``, ``date_start``, ``date_end``,
    ``manager_user_id`` — владелец доски): команда заводит «Проект» из них,
    и доска после связи повторяет его без правок. Своего кода у доски нет —
    код «Проекта» команда выводит из ``id``.
    """
    require_service("tasks")
    from .models import Project
    from .services.project_link import STATUS_TO_PROJECT

    return [{"id": row["id"], "name": row["name"], "status": STATUS_TO_PROJECT.get(row["status"], "active"),
             "date_start": row["start_date"], "date_end": row["end_date"],
             "manager_user_id": row["owner_id"]}
            for row in Project.objects.filter(project_ref="").order_by("id")
            .values("id", "name", "status", "start_date", "end_date", "owner_id")]


def linked_project_refs() -> set[str]:
    """Ключи «Проектов», у которых уже есть доска задач (одна на проект)."""
    require_service("tasks")
    from .models import Project

    return set(Project.objects.exclude(project_ref="").values_list("project_ref", flat=True))


def set_project_ref(project_id: int, project_ref: str) -> None:
    """Записать ссылку доски на «Проект» БЗО (строка UUID, не FK). Поля доски
    вызывающий уже перенёс в «Проект» (``projects_without_ref``)."""
    require_service("tasks")
    from .models import Project

    Project.objects.filter(pk=project_id).update(project_ref=project_ref)


class ContractorLinkConflict(Exception):
    """Связать партнёра с контрагентом нельзя: партнёр уже за другим
    контрагентом, БИН/ИИН пары расходится и т. п. Текст — для человека,
    вызывающий отдаёт его как 409.

    Своё исключение интерфейса, а не сервисное: соседу нельзя импортировать
    ``apps.tasks.services``, а ловить ему что-то нужно."""


def _bpp_counterparties_of(source_ids) -> dict[str, str]:
    """``{ключ контрагента contracts строкой: ключ контрагента bpp}`` — по
    связям переноса B6.1. Неперенесённых в ответе нет."""
    from apps.bpp import interface as bpp

    from .services.contractor_service import MIGRATED_COUNTERPARTY

    source_type, target_type = MIGRATED_COUNTERPARTY
    out = {}
    for source, targets in bpp.migrated_targets(source_type, source_ids).items():
        for target in targets:
            if target["target_type"] == target_type:
                out[source] = target["target_id"]
    return out


def get_contractors_by_counterparty(source_ids) -> dict[int, dict]:
    """Партнёры, связанные с контрагентами «Договоров», — ``{ключ
    контрагента contracts: {id, name, status}}``. Для карточки контрагента в
    «Договорах»: «работает у нас на объектах как партнёр …». Батчем — реестр
    контрагентов показывает всех разом. Контрагенты без партнёра в ответ не
    попадают.

    С A6.1 партнёр ссылается на контрагента ``bpp``, поэтому контрагент
    «Договоров» находит своего партнёра через связь переноса B6.1: не
    перенесён — партнёра у него нет. Модуль ``bpp`` выключен —
    ``ServiceDisabled`` (сосед его уже ловит)."""
    require_service("tasks")
    from .services import contractor_service

    ids = sorted({int(source) for source in source_ids if source is not None})
    if not ids:
        return {}
    moved = _bpp_counterparties_of(ids)
    partners = contractor_service.contractors_by_counterparty(moved.values())
    out = {}
    for source, key in moved.items():
        row = partners.get(key)
        if row is not None:
            out[int(source)] = {"id": row.id, "name": row.name, "status": str(row.status)}
    return out


def link_contractor_to_counterparty(contractor_id: int, source_id: int) -> dict:
    """Связать партнёра с контрагентом «Договоров» — для карточки
    контрагента, заведённой «из партнёра». Зовётся в транзакции соседа:
    откатится создание контрагента — откатится и связь.

    С A6.1 партнёр связывается с контрагентом ``bpp``, в который перенесён
    контрагент «Договоров» (связь переноса B6.1). Неперенесённый — отказ
    ``ContractorLinkConflict``: связывать партнёра теперь нужно на его
    карточке, выбором контрагента «Закупок и оплат». Дальше — те же
    проверки, что у правки карточки партнёра (БИН/ИИН пары, один партнёр на
    контрагента), плюс запрет молча перепривязать уже связанного партнёра.
    Неизвестный партнёр — ``Http404``.
    """
    require_service("tasks")
    from .services import contractor_service

    target = _bpp_counterparties_of([source_id]).get(str(source_id))
    if target is None:
        raise ContractorLinkConflict(
            "Контрагент не перенесён в модуль «Закупки и оплаты» — свяжите партнёра "
            "с контрагентом на карточке партнёра")
    try:
        row = contractor_service.link_counterparty(contractor_id, target)
    except contractor_service.CounterpartyLinkConflict as exc:
        raise ContractorLinkConflict(str(exc)) from exc
    return {"id": row.id, "name": row.name, "status": str(row.status)}


def unlink_counterparty(source_id: int) -> None:
    """Контрагента «Договоров» удалили. С A6.1 партнёр ссылается на
    контрагента ``bpp``, а не «Договоров», поэтому снимать нечего: удаление
    старой карточки контрагента ``bpp`` не трогает. Функция остаётся ради
    вызова из ``apps.contracts`` (раздел заморожен, A6.2) — идемпотентно и
    без действия."""
    require_service("tasks")
    del source_id


def push_notification(*, recipient_id: int, verb: str,
                      actor_id: int | None = None,
                      actor_avatar_url: str | None = None,
                      target_type: str | None = None,
                      target_id: int | str | None = None) -> dict | None:
    """Создать уведомление в колокольчике от имени соседней аппки.

    Замена подписчику ``notify_sync``: messenger («вам написали»), mail
    («новое письмо»), конференции и кадры зовут это вместо публикации в Redis.

    С задачи A1.5 модуля БЗО строка пишется в центр уведомлений
    (``apps.notifications``, public), а не в ``tasks.Notification``: сигнатура
    и окно дедупликации прежние, компания — из текущего контекста (без
    контекста уведомление общее). Только колокольчик (``deliver=False``):
    письмо о каждом сообщении было бы новым поведением, а не переездом.

    Идемпотентно в пределах ``_DEDUPE_WINDOW``: если такое же уведомление
    этому получателю уже создано за последние 5 минут — возвращается
    ``None`` и новая строка НЕ пишется.

    ``actor_avatar_url`` сохраняется снимком на момент записи: это
    точка-во-времени, и последующая смена аватара не должна переписывать
    историю.
    """
    require_service("tasks")
    from apps.notifications import interface as notifications
    from htqweb.tenancy.context import current_company_or_none

    ids = notifications.notify(
        recipients=[recipient_id], event=f"tasks.{target_type or 'generic'}", title=verb,
        company_slug=current_company_or_none(), target_type=target_type or "",
        target_id=str(target_id) if target_id is not None else "", actor_id=actor_id,
        actor_avatar_url=actor_avatar_url, deliver=False,
        dedupe_window_seconds=int(_DEDUPE_WINDOW.total_seconds()))
    if not ids:
        return None
    return {"id": ids[0], "recipient_id": recipient_id, "verb": verb,
            "target_type": target_type, "target_id": target_id}


def legacy_notifications() -> list[dict]:
    """Все строки старой ленты ``tasks.Notification`` текущей компании — для
    переноса в центр уведомлений (``manage.py notifications_import_tasks``).

    Ключи: ``id, recipient_id, actor_id, verb, actor_avatar_url, target_type,
    target_id, task_id, is_read, read_at, created_at``. После переноса на бою
    модель удаляется отдельной contract-миграцией.
    """
    require_service("tasks")
    from .models import Notification

    return list(Notification.objects.order_by("id").values(
        "id", "recipient_id", "actor_id", "verb", "actor_avatar_url", "target_type",
        "target_id", "task_id", "is_read", "read_at", "created_at"))


def _conference_payload(event, invitee_ids: list[int]) -> dict:
    return {
        "id": event.id,
        "title": event.title,
        "start_at": event.start_at,
        "end_at": event.end_at,
        "creator_id": event.creator_id,
        "room_id": event.conference_room_id,
        "invitee_ids": invitee_ids,
    }


def get_conference_event_for_room(room_id: str) -> dict | None:
    """Событие календаря, которому принадлежит эта комната.

    Поиск ТОЧНЫЙ, без разрешения неоднозначностей: комната уникальна среди
    conference-событий (constraint ``uq_calendar_conference_room``). ``None``
    — встречу собрали кнопкой «Создать комнату», минуя календарь; это
    нормальный случай, а не ошибка.
    """
    require_service("tasks")
    from .models import CalendarEvent

    event = (CalendarEvent.objects
             .filter(event_type="conference",
                     conference_room_id=(room_id or "").strip())
             .prefetch_related("participants")
             .first())
    if event is None:
        return None

    invitees = {p.user_id for p in event.participants.all()}
    if event.creator_id:
        invitees.add(event.creator_id)
    return _conference_payload(event, sorted(invitees))


def list_user_conference_events(user_id: int | None, *, period_start, period_end,
                                include_all: bool = False) -> list[dict]:
    """Конференции периода ``[period_start, period_end)``, где человек участник
    или автор.

    ``period_start``/``period_end`` — это МОМЕНТЫ (aware ``datetime``), не
    даты. Раньше здесь стояли даты и фильтр по ``start_at__date``/
    ``end_at__date``, а ``__date`` Django вычисляет в АКТИВНОМ поясе — а
    активного пояса в проекте нет (``timezone.activate()`` нигде не
    вызывается), значит бралась дата в UTC. Вызывающие снаружи (обзор
    конференций) считают границы суток в поясе платформы, и «дата события в
    UTC» с «датой суток в Алматы» — разные числа в районе полуночи;
    событие тихо выпадало из окна. Сравнение по моментам это убирает вовсе:
    вопрос «в каком поясе брать дату» здесь просто не возникает — интервалы
    либо пересекаются, либо нет, независимо от пояса. Пояс нужен ровно один
    раз — там, где сутки превращаются в границы (см.
    ``apps.conference.services.platform_time``), а не здесь.

    ``include_all=True`` — для администратора платформы: фильтр по человеку
    снимается целиком.

    Отменённые экземпляры (``EventException``) выбрасываются: их участники не
    должны ни видеть встречу в списке, ни получать письмо о её начале.
    Механизма повторов у событий сейчас нет, поэтому «экземпляр» — это само
    событие, отменённое на свою же дату.
    """
    require_service("tasks")
    from django.db.models import Q

    from .models import CalendarEvent

    # Пересечение интервалов: событие входит в период, если начинается ДО
    # его конца и заканчивается ПОСЛЕ его начала (конец периода —
    # эксклюзивная граница).
    queryset = (CalendarEvent.objects
                .filter(event_type="conference",
                        conference_room_id__isnull=False,
                        start_at__lt=period_end,
                        end_at__gt=period_start)
                .exclude(exceptions__is_cancelled=True)
                .prefetch_related("participants"))
    if not include_all:
        if user_id is None:
            return []
        queryset = queryset.filter(
            Q(creator_id=user_id) | Q(participants__user_id=user_id))

    rows = []
    for event in queryset.distinct().order_by("start_at"):
        invitees = {p.user_id for p in event.participants.all()}
        if event.creator_id:
            invitees.add(event.creator_id)
        rows.append(_conference_payload(event, sorted(invitees)))
    return rows


# ── Типы задач с хозяином (рекрутинг, 22.11) ─────────────────────────────
#
# Сосед регистрирует обработчик своего типа задачи (``services/type_handlers``)
# и дальше ставит и двигает такие задачи ТОЛЬКО этими функциями: они идут
# внутренним путём сервисов задач — с журналом, уведомлениями ``task_notify``
# и событиями автоматизации, как правки автоматизации. Права на свой предмет
# сосед проверяет сам: здесь проверок прав нет.


def register_type_handler(slug: str, *, owner: str, label: str, creatable: bool = False,
                          hint=None, prepare=None, created=None, status_changed=None,
                          deleted=None, card=None, forbidden_message: str | None = None) -> None:
    """Объявить задачи типа ``slug`` своим предметом. Зовётся из ``ready()``
    соседа — без обращения к БД и без ``require_service``: на старте процесса
    ни компании, ни реестра сервисов ещё нет. Контракт колбэков —
    докстринг ``apps/tasks/services/type_handlers.py``."""
    from .services import type_handlers

    type_handlers.register(type_handlers.TypeHandler(
        slug=slug, owner=owner, label=label, creatable=creatable, hint=hint,
        prepare=prepare, created=created, status_changed=status_changed,
        deleted=deleted, card=card, forbidden_message=forbidden_message))


def create_linked_task(*, type_slug: str, summary: str, description: str = "",
                       parent_id: int | None = None, assignee_id: int | None = None,
                       reporter_id: int | None = None, due_date=None,
                       checklist: tuple[str, list[str]] | None = None) -> int:
    """Поставить задачу своего типа; вернуть её id.

    С ``parent_id`` — подзадача: отдел, проект, объект и приоритет берутся у
    родителя, как у подзадачи автоматизации, поэтому домашние доски у них
    общие. ``checklist`` — ``(название, пункты)``. Исполнитель получает
    обычное «вас назначили»."""
    require_service("tasks")
    from .models import Task
    from .schemas import AssigneeAssignment, TaskCreate
    from .services import checklist_service, task_service

    parent = (Task.objects.filter(pk=parent_id, is_deleted=False).first()
              if parent_id is not None else None)
    data = TaskCreate(
        summary=(summary.strip() or "Задача")[:500], description=description[:10000],
        task_type=type_slug, status="todo", reporter_id=reporter_id,
        parent_id=parent.pk if parent else None,
        department_id=parent.department_id if parent else None,
        project_id=parent.project_id if parent else None,
        site_id=parent.site_id if parent else None,
        priority=parent.priority if parent else "medium",
        assignees=([AssigneeAssignment(user_id=assignee_id, role="primary")]
                   if assignee_id else []),
        due_date=due_date)
    task = task_service.create_task(data, user_id=reporter_id, scope=None)
    if checklist is not None:
        title, items = checklist
        checklist_service.add_checklist(task, title, list(items), reporter_id)
    return task.pk


def check_linked_items(task_id: int, texts, *, actor_id: int | None = None) -> int:
    """Отметить выполненными пункты чек-листов своей задачи по тексту пункта.

    Хозяин типа закрывает то, что сделал сам (рекрутинг: карточка сотрудника
    заведена — пункт «Карточка сотрудника в «Кадрах»»). Путь — тот же, что у
    галочки на карточке: журнал задачи и события автоматизации; уже
    отмеченные и удалённая задача пропускаются. Возвращает, сколько отмечено."""
    require_service("tasks")
    from .models import Task, TaskChecklistItem
    from .services import checklist_service

    wanted = {t.strip() for t in texts if t and t.strip()}
    task = Task.objects.filter(pk=task_id, is_deleted=False).first() if task_id else None
    if task is None or not wanted:
        return 0
    done = 0
    for item in (TaskChecklistItem.objects.select_related("checklist")
                 .filter(checklist__task=task, is_done=False, text__in=wanted)):
        checklist_service.set_item_done(task, item, True, actor_id)
        done += 1
    return done


def move_task(task_id: int, target: str, *, actor_id: int | None = None) -> bool:
    """Перевести задачу в колонку ``target`` (по рёбрам схемы переходов, для
    людей — одной правкой). ``False`` — задача уже там или удалена."""
    require_service("tasks")
    from .services import task_service

    return task_service.move_internal(task_id, target, actor_id)


_LINKED_FIELDS = frozenset({"summary", "description", "due_date", "assignee_id"})


def update_linked_task(task_id: int, *, actor_id: int | None = None, **fields) -> None:
    """Поправить свою задачу: ``summary``, ``description``, ``due_date``,
    ``assignee_id`` (основной исполнитель). Удалённая задача — молча
    пропускается: заявку могли удалить на доске."""
    require_service("tasks")
    from .models import Task
    from .schemas import TaskUpdate
    from .services import task_service

    unknown = set(fields) - _LINKED_FIELDS
    if unknown:
        raise ValueError(f"update_linked_task: поля {sorted(unknown)} не правятся")
    if not fields or not Task.objects.filter(pk=task_id, is_deleted=False).exists():
        return
    task_service.update_task(task_id, TaskUpdate(**fields), user_id=actor_id, scope=None)


def claim_task(task_id: int, user_id: int) -> None:
    """«Взять в работу» от имени ``user_id``: он — основной исполнитель,
    задача — «В работе». Уже взята — 409 ``task_claim_unavailable``."""
    require_service("tasks")
    from .services import task_service

    task_service.claim_internal(task_id, user_id)


def delete_linked_task(task_id: int, *, actor_id: int | None = None) -> bool:
    """Убрать свою задачу с досок — мягкое удаление, как кнопкой «Удалить»:
    строка и её журнал остаются в базе. ``False`` — задачи нет или она уже
    удалена. Хозяин типа узнаёт об этом своим колбэком ``deleted``."""
    require_service("tasks")
    from django.db import transaction

    from .models import Task
    from .services import task_service

    with transaction.atomic():
        if not Task.objects.filter(pk=task_id, is_deleted=False).exists():
            return False
        task_service.delete_task(task_id, actor_id=actor_id)
    return True
