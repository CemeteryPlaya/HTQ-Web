"""Публичный API аппки hr для ДРУГИХ аппок (контракт PLAN.md §7).

Производитель: Поток A. Потребители: apps.tasks (отдел проекта),
apps.approvals (assignee_resolver). Прямой импорт apps.hr.models /
apps.hr.services из другой аппки запрещён и ловится
apps/core/tests/test_app_isolation.py — только через этот модуль.

Сигнатуры зафиксированы (менять только совместно A↔B). Каждая функция
начинается с require_service("hr"): если аппка выключена, вызывающий получает
ServiceDisabled (api_view → 503), а не молчаливый неверный ответ.

Возвращаются простые словари, а не ORM-объекты: сосед не должен зависеть от
внутренней модели hr.
"""
from __future__ import annotations

from datetime import date

from django.db.models import Q
from django.utils import timezone

from apps.core.services import require_service

from apps.hr.models import Department, Employee, EmployeeStatus, Position
from apps.users import interface as users
from htqweb.platform_time import platform_today

_BRIEF_FIELDS = ("id", "name", "path", "is_active")


def get_department_brief(department_id: int) -> dict | None:
    require_service("hr")
    return Department.objects.filter(id=department_id).values(*_BRIEF_FIELDS).first()


def get_departments_brief(department_ids: list[int]) -> list[dict]:
    require_service("hr")
    ids = list(department_ids)
    if not ids:
        return []
    return list(Department.objects.filter(id__in=ids).values(*_BRIEF_FIELDS))


_EMPLOYEE_BRIEF_VALUES = (
    "id", "first_name", "last_name", "department_id",
    "position_id", "position__title", "status",
    "position__is_manager", "position__external_hierarchy",
    "position__serves_subsidiaries", "termination_date",
)


def _dismissed(status: str, termination_date: date | None, today: date) -> bool:
    """Уволен ли человек на ``today`` — для прав и входа (аудит 25.11).

    «Уволен» в карточке ставят и заранее («Применить к карточке» приказа с
    будущей датой), а день увольнения — последний рабочий день (ТК РК; так же
    считает возмещение обучения). Поэтому права и вход закрываются со
    СЛЕДУЮЩЕГО дня после даты увольнения; без даты — сразу."""
    if status != EmployeeStatus.TERMINATED:
        return False
    return termination_date is None or termination_date < today


def get_employee_brief(user_id: int, *, email: str | None = None) -> dict | None:
    """Карточка сотрудника по user_id из JWT. Мягко удалённые не отдаются.

    ``email`` (финальная волна блока I, рулинг L) — второй ключ поиска для
    карточки, привязанной к учётке только почтой (``user_id`` пуст): так
    искал карточку старый кадровый резолвер (``1f69716:backend/apps/hr/
    access.py::resolve_hr_access`` — ``Q(user_id) | Q(email)``) и так же
    ищет её до сих пор самообслуживание ``/employees/me``
    (``employee_service.get_my_employee``). Без него держатель такой
    карточки терял бы должностные роли (``apps.access.services.resolve``),
    сохраняя анкету. Сравнение точное, как в обоих источниках. Карточка по
    ``user_id`` приоритетнее: почтой ищется, только если её нет.
    Без ``email`` — поведение прежнее, другие вызывающие его не передают.
    """
    require_service("hr")
    alive = Employee.objects.filter(is_deleted=False)
    today = platform_today()
    row = alive.filter(user_id=user_id).values(*_EMPLOYEE_BRIEF_VALUES).first()
    if row is None and email:
        row = alive.filter(email=email).values(*_EMPLOYEE_BRIEF_VALUES).first()
    if row is None:
        return None
    return {
        "id": row["id"],
        "full_name": f"{row['last_name']} {row['first_name']}",
        "department_id": row["department_id"],
        # Единственный шов стадии 2 с кадровым доменом: apps.access ключует
        # роли на должности и обязана получать её id, а не заголовок
        # (спека docs/plans/2026-08-29-stage2-access-and-roles-spec.md, §1.5).
        # Ключ добавлен АДДИТИВНО — остальные читает действующий фронт.
        "position_id": row["position_id"],
        "position_title": row["position__title"],
        # Второй шов стадии 2 с кадровым доменом: внешнюю иерархию включают
        # два поля ДОЛЖНОСТИ, а читает их apps.access, который моделей HR не
        # импортирует (apps/access/services/hierarchy.py::_is_external_manager).
        # Ключи добавлены АДДИТИВНО — остальные читает действующий фронт.
        "is_manager": row["position__is_manager"],
        "external_hierarchy": row["position__external_hierarchy"],
        # Третий шов: «обслуживает дочерние компании» — читает apps.access
        # (roadmap §5.C), тем же способом, что и пара полей внешней иерархии
        # выше. Ключ добавлен АДДИТИВНО — остальные читает действующий фронт.
        "serves_subsidiaries": row["position__serves_subsidiaries"],
        "status": row["status"],
        # Аудит 25.11: уволенный (после даты увольнения) не получает ролей
        # должности — ни своих (``access.services.resolve``), ни наследуемых
        # в дочерние компании, и не считается руководителем.
        "dismissed": _dismissed(row["status"], row["termination_date"], today),
    }


def site_usage(site_id: int) -> dict[str, int]:
    """Что в кадрах держится за объект ``tasks.Site`` (аудит связей 26.11).

    ``{employees, trips, orders}`` — карточки (и уволенных: объект — часть их
    истории и подписи в деле), командировки на объект и приказы с объектом.
    Ссылки — голые id без внешнего ключа, поэтому удаление объекта в «Задачах»
    (``site_service.delete_site``) молча оставило бы их висящими: подпись
    «Объект» пропала бы из карточек, командировок и печатных форм. Зовёт его
    именно удаление; закрывают объект статусом «закрыт» (модуль «Объекты»)."""
    require_service("hr")
    from apps.hr.models import BusinessTrip, PersonnelOrder

    return {
        "employees": Employee.objects.filter(site_id=site_id, is_deleted=False).count(),
        "trips": BusinessTrip.objects.filter(site_id=site_id).count(),
        "orders": PersonnelOrder.objects.filter(site_id=site_id).count(),
    }


def site_headcounts(site_ids) -> dict[int, int]:
    """Сколько работающих (не уволенных) сотрудников числится на объектах:
    ``{site_id: N}``, объекты без людей — 0. Только числа, без ФИО: их читает
    карточка «Проекта» (26.11), где кадровых прав может не быть."""
    require_service("hr")
    from django.db.models import Count

    ids = [int(site_id) for site_id in site_ids]
    counts = dict(Employee.objects.filter(site_id__in=ids, is_deleted=False)
                  .exclude(status=EmployeeStatus.TERMINATED)
                  .values_list("site_id").annotate(n=Count("id")).values_list("site_id", "n"))
    return {site_id: counts.get(site_id, 0) for site_id in ids}


def dismissal_refusal(user_id: int) -> str | None:
    """Почему учётке закрыт вход в ТЕКУЩУЮ компанию, или ``None``.

    Вход закрыт, если карточка учётки здесь — уволенного после даты
    увольнения (аудит 25.11). Нет карточки — решает только членство (директор
    холдинга, подрядчик, служебная учётка). Членство не отзывается (решение
    16.10): вновь принятому вход возвращает сама карточка — статус снова
    «Активен», — без участия суперпользователя."""
    require_service("hr")
    today = platform_today()
    rows = list(Employee.objects.filter(user_id=user_id, is_deleted=False)
                .values_list("status", "termination_date"))
    if not rows or not all(_dismissed(status, until, today) for status, until in rows):
        return None
    last = max((until for _, until in rows if until is not None), default=None)
    when = f" {last:%d.%m.%Y}" if last else ""
    return f"Вход в компанию закрыт: сотрудник уволен{when}. Обратитесь в отдел кадров."


def user_has_permission(user_id: int, permission: str) -> bool:
    """Есть ли у сотрудника явное право его должности.

    Предметные аппки не должны угадывать роль по названию должности
    («Бухгалтер») или импортировать ``Employee``/``Position`` напрямую.
    Они спрашивают эту узкую функцию, а HR остаётся владельцем матрицы
    ``Position.permissions``. Глобальный админ проверяется вызывающей
    аппкой до этого вызова.
    """
    require_service("hr")
    employee = (Employee.objects.filter(user_id=user_id, is_deleted=False)
                .select_related("position").first())
    if employee is None:
        return False
    raw = employee.position.permissions
    if not isinstance(raw, dict):
        return False
    permissions = raw.get("permissions")
    return isinstance(permissions, list) and permission in permissions


def list_departments_brief(limit: int = 500) -> list[dict]:
    """Все отделы разом — для наполнения и админских выборок.

    ``get_departments_brief`` требует список id, которого у вызывающего
    может не быть: команде наполнения apps.tasks нужно разложить проекты
    по РЕАЛЬНЫМ отделам, а какие они — она узнаёт только отсюда.
    """
    require_service("hr")
    return list(
        Department.objects.order_by("path").values(*_BRIEF_FIELDS)[:limit]
    )


def list_employees_brief(limit: int = 500) -> list[dict]:
    """Действующие сотрудники: кто они, в каком отделе и есть ли учётка.

    ``user_id`` отдаётся намеренно: в apps.tasks исполнитель задачи,
    владелец проекта и руководитель объекта — это ИМЕННО user_id (их имена
    резолвит apps.users), а не PK строки Employee. Без этого поля сосед не
    может связать сотрудника с задачей и вынужден был бы лезть в модели hr
    напрямую.
    """
    require_service("hr")
    rows = (
        Employee.objects.filter(is_deleted=False)
        .select_related("position")
        .order_by("last_name", "first_name")
        .values("id", "first_name", "last_name", "email", "user_id",
                "department_id", "position__title", "status")[:limit]
    )
    return [
        {
            "id": row["id"],
            "full_name": f"{row['last_name']} {row['first_name']}".strip(),
            "email": row["email"],
            "user_id": row["user_id"],
            "department_id": row["department_id"],
            "position_title": row["position__title"],
            "status": row["status"],
        }
        for row in rows
    ]


def employees_brief(ids: list[int] | None = None, *, query: str = "",
                    limit: int = 20) -> list[dict]:
    """Сотрудники для проектной структуры (``apps.project``, спек
    docs/plans/2026-10-06-project-structure-spec.md §4).

    По списку ``ids`` — эти сотрудники, ВКЛЮЧАЯ уволенных и мягко удалённых
    (``active=False``): схема проекта помечает их «уволен», а не теряет.
    Без ``ids`` — поиск ДЕЙСТВУЮЩИХ по словам запроса в фамилии, имени и
    отчестве (каждое слово обязано найтись), по ФИО, не больше ``limit``.
    Ключ ``id`` — ``Employee.id``: в структуре стоят и сотрудники без учётки
    (рабочие), поэтому ``user_id`` отдаётся рядом, а не вместо. Только
    чтение; кадровых прав вызывающего не проверяет — права решает аппка-
    потребитель.
    """
    require_service("hr")
    rows = Employee.objects.select_related("position")
    if ids is not None:
        rows = rows.filter(id__in=list(ids))
    else:
        rows = rows.filter(is_deleted=False, status=EmployeeStatus.ACTIVE)
        for word in query.split():
            rows = rows.filter(Q(last_name__icontains=word) | Q(first_name__icontains=word)
                               | Q(middle_name__icontains=word))
        rows = rows.order_by("last_name", "first_name", "id")[:limit]
    return [{
        "id": e.id,
        "full_name": " ".join(p for p in (e.last_name, e.first_name, e.middle_name or "") if p),
        "user_id": e.user_id,
        "position_title": e.position.title,
        "active": (not e.is_deleted) and e.status == EmployeeStatus.ACTIVE,
    } for e in rows]


def get_positions_brief(position_ids: list[int]) -> list[dict]:
    """Position directory for a neighbouring app's configuration screen.

    A signoff route stores a position, never an employee or platform account.
    Inactive positions are returned too: an administrator must be able to see
    and repair an old route rather than have its reference disappear from the
    editor.

    ``serves_subsidiaries`` was added additively (block C, task 7): apps.access
    already knows a position's *own* serving flag one at a time via
    ``get_employee_brief`` (``inheritance.inherit``); the external-holders
    listing (``apps.access.services.holders.external_holders``) instead starts
    from a batch of position ids that already hold a granted role
    (``PositionRole``) and needs the flag for all of them at once, without a
    second bespoke bulk function. Existing callers destructure specific keys
    and are unaffected by the extra one.
    """
    require_service("hr")
    ids = list(dict.fromkeys(position_ids))
    if not ids:
        return []
    rows = (Position.objects.filter(id__in=ids).select_related("department")
            .values("id", "title", "department__name", "is_active",
                    "serves_subsidiaries"))
    return [
        {
            "id": row["id"],
            "title": row["title"],
            "department_name": row["department__name"],
            "is_active": row["is_active"],
            "serves_subsidiaries": row["serves_subsidiaries"],
        }
        for row in rows
    ]


def list_positions_brief() -> list[dict]:
    """Все должности ТЕКУЩЕЙ схемы компании — справочник для редактора
    маршрута согласования.

    Тот же набор ключей, что у ``get_positions_brief``, по всей схеме сразу.
    Нужен signoff (БЗО, B8.1): этап маршрута дочерней компании вправе стоять
    на должности холдинга, а кадровый API отдаёт должности только компании
    запроса — signoff входит в схему холдинга (``use_company``) и спрашивает
    её справочник здесь. Неактивные — тоже, с признаком: старый маршрут
    должен показывать, на какой должности стоит, а не терять её.
    """
    require_service("hr")
    rows = (Position.objects.select_related("department")
            .order_by("title", "id")
            .values("id", "title", "department__name", "is_active"))
    return [{"id": row["id"], "title": row["title"],
             "department_name": row["department__name"],
             "is_active": row["is_active"]} for row in rows]


def list_positions_hr_levels() -> list[dict]:
    """Должности текущей компании плюс их HR-уровень — для переноса ролей.

    Единственный потребитель — ``apps.access`` (команда переноса кадровых
    уровней в роли должностей, ``access_backfill_positions``, блок I задача
    2): сама эвристика уровня (``apps.hr.access.classify_hr_level``) — это
    HR-домен, и соседняя аппка не вправе ни импортировать её напрямую
    (``apps/core/tests/test_app_isolation.py``), ни повторить у себя — риск
    задачи явно требует не изобретать свою эвристику.

    Без лимита/пагинации НАМЕРЕННО (раунд правок 1 задачи 2): единственный
    вызывающий — одноразовый перенос данных, и для него полнота — это
    единственная гарантия, ради которой он написан. Обрезанный молча список
    напечатал бы честную на вид сводку по НЕПОЛНОМУ множеству должностей —
    перенос выглядел бы завершённым, не будучи им. Функция внутренняя
    (``apps.hr.interface``, не публичный HTTP-путь), зовётся один раз за
    прогон команды на одну компанию — постранично тут нечего разбивать.

    ``hr_level`` каждой должности посчитан ТЕМ ЖЕ порядком, каким ДО задачи 9
    блока I ``resolve_hr_access`` резолвил его для живого токена (резолвер
    снят вместе со старой моделью прав — порядок сохранён здесь буквально,
    ради него ``apps.hr.access`` и не удалён целиком, см. его докстринг):

    1. Явный ``Position.permissions["hr_level"]`` — действует и без
       держателя вовсе (должность ещё не занята, но уровень уже назначен).
    2. Иначе — один из держателей должности (действующая, не мягко
       удалённая запись ``Employee``; при нескольких — первый по ``id``,
       детерминированно) и по НЕЙ ``classify_hr_level``, которая сама
       повторяет п.1 для карточки держателя и только потом падает на
       эвристику по названию должности/отдела — тот же порядок, каким жил
       старый резолвер.

    ``None``, если ни explicit-переопределения, ни держателя, по которому
    угадать, нет — перенос не должен выдумывать доступ там, где сегодня его
    ни у кого нет.

    ``divergent``/``holder_levels`` (раунд правок 1 задачи 2): ``Employee.
    department`` — независимый FK, не связанный с ``Position.department``, а
    ``classify_hr_level`` смотрит в том числе на отдел ДЕРЖАТЕЛЯ — то есть до
    задачи 9 (пока резолвер ещё жил на каждый запрос) два держателя ОДНОЙ
    должности МОГЛИ иметь разные уровни, каждый по своей карточке. Перенос
    ставит должности ОДНУ
    роль (по правилу «первый держатель по id» — правило не меняется), но обязан
    сделать расхождение ВИДИМЫМ, а не проглотить его: ``divergent=True`` и
    ``holder_levels`` (отсортированный кортеж всех различных уровней,
    встретившихся среди держателей этой должности, включая ``None``) — если
    и только если у должности больше одного держателя и они дают больше
    одного различного уровня. Пусто/``False`` иначе — в т.ч. всегда при
    explicit-переопределении: оно не зависит от держателя, поэтому все
    держатели такой должности неизбежно дают один и тот же уровень.

    ``explicit_list``/``explicit_keys`` (финальная волна блока I, рулинг K):
    ТРЕТИЙ источник старой модели. До задачи 9 непустой список
    ``Position.permissions["permissions"]`` ЗАМЕНЯЛ пресет уровня целиком —
    права держателя были ровно ``список ∩ ALL_KEYS``, а уровень решал только
    «есть ли доступ вообще» (``1f69716:backend/apps/hr/access.py::
    resolve_hr_access``). ``explicit_list`` — список непуст (именно это
    условие проверял старый резолвер, до пересечения); ``explicit_keys`` —
    отсортированное пересечение с ``apps.hr.permissions.ALL_KEYS``, пустое,
    если списка нет (``apps.hr.access._explicit_keys_from_permissions``).
    Решение, во что список переносится, — за вызывающим
    (``access_backfill_positions``): здесь только данные.

    Действует в контексте ТЕКУЩЕЙ компании, как ``substitutes_for``/
    ``participant_position``: вызывающий сам входит в схему нужной компании
    через ``htqweb.tenancy.db.use_company``.
    """
    require_service("hr")
    from apps.hr.access import (
        _explicit_keys_from_permissions,
        _level_from_permissions,
        classify_hr_level,
    )

    positions = list(Position.objects.all().order_by("id"))
    if not positions:
        return []

    holders_by_position: dict[int, list[Employee]] = {}
    holders = (
        Employee.objects.filter(
            is_deleted=False, position_id__in=[p.id for p in positions],
        )
        .select_related("department", "position")
        .order_by("position_id", "id")
    )
    for employee in holders:
        holders_by_position.setdefault(employee.position_id, []).append(employee)

    result = []
    for position in positions:
        position_holders = holders_by_position.get(position.id, [])
        if position_holders:
            level = classify_hr_level(position_holders[0])
            holder_levels = tuple(sorted(
                {classify_hr_level(holder) for holder in position_holders},
                key=lambda value: (value is None, value),
            ))
        else:
            level = _level_from_permissions(position)
            holder_levels = ()

        divergent = len(holder_levels) > 1
        explicit_list, explicit_keys = _explicit_keys_from_permissions(position)
        result.append({
            "id": position.id,
            "title": position.title,
            "is_active": position.is_active,
            "hr_level": level,
            "divergent": divergent,
            "holder_levels": holder_levels if divergent else (),
            "explicit_list": explicit_list,
            "explicit_keys": explicit_keys,
        })
    return result


def legacy_key_nodes() -> dict[str, tuple[str, tuple[str, ...]]]:
    """Старый кадровый ключ → (узел реестра прав, признаки глубины).

    Копия ``apps.hr.legacy_roles.KEY_TO_NODE`` для ``apps.access`` — тот
    раскладывает явный список ключей должности в именную роль
    (``access_backfill_positions``, рулинг K финальной волны блока I) и
    импортировать ``legacy_roles`` напрямую не вправе
    (``apps/core/tests/test_app_isolation.py``). Ключи ``DEFERRED_KEYS``
    (чужой ключ ``contracts``) в таблице отсутствуют — ровно как в
    ``KEY_TO_NODE``: вызывающий узнаёт отложенный ключ по его отсутствию.
    """
    require_service("hr")
    from apps.hr.legacy_roles import KEY_TO_NODE

    return {key: (node, tuple(flags)) for key, (node, flags) in KEY_TO_NODE.items()}


def resolve_position_users(position_ids: list[int], *,
                           on_date: date | None = None) -> dict[int, list[int]]:
    """Resolve HR positions to their current, usable platform accounts.

    The answer deliberately contains only employees who are active, not soft
    deleted, linked to an account, and whose account is active.  This keeps a
    route declarative ("financial controller") while a live approval task
    remains attributable to one concrete JWT identity.

    Кроме держателей — временные исполнители должности, действующие на
    ``on_date`` (по умолчанию сегодня по Алматы — ``platform_today``, а не
    дата UTC, M-02; мастер-план БЗО, D-22): так этап
    должности, чей держатель в отпуске или ещё не назначен, получает
    исполнителя. Держатели идут первыми, исполнители — за ними, без дублей.
    """
    require_service("hr")
    from apps.hr.services import acting_service

    ids = list(dict.fromkeys(position_ids))
    if not ids:
        return {}

    rows = list(
        Employee.objects.filter(
            position_id__in=ids,
            status=EmployeeStatus.ACTIVE,
            is_deleted=False,
            user_id__isnull=False,
            position__is_active=True,
        ).values("position_id", "user_id")
    )
    acting = acting_service.active_user_ids(ids, on_date or platform_today())
    candidates: dict[int, list[int]] = {position_id: [] for position_id in ids}
    for row in rows:
        candidates[row["position_id"]].append(row["user_id"])
    for position_id, user_ids in acting.items():
        candidates[position_id].extend(user_ids)

    briefs = {row["id"]: row for row in users.get_users_brief(
        [user_id for user_ids in candidates.values() for user_id in user_ids]
    )}
    resolved: dict[int, list[int]] = {position_id: [] for position_id in ids}
    for position_id, user_ids in candidates.items():
        for user_id in dict.fromkeys(user_ids):
            brief = briefs.get(user_id)
            if brief and brief.get("is_active"):
                resolved[position_id].append(user_id)
    return resolved


def acting_holders(position_id: int, on_date: date) -> list[int]:
    """Учётные записи временных исполнителей должности на дату (D-22) —
    только активные, как у ``resolve_position_users``; держатели сюда не
    входят. Пусто — на эту дату должность никто временно не исполняет."""
    require_service("hr")
    from apps.hr.services import acting_service

    user_ids = acting_service.active_user_ids([position_id], on_date)[position_id]
    if not user_ids:
        return []
    active = {row["id"] for row in users.get_users_brief(user_ids) if row.get("is_active")}
    return [user_id for user_id in user_ids if user_id in active]


def link_employee_user(employee_id: int, user_id: int) -> bool:
    """Привязать платформенную учётку к карточке сотрудника.

    Запись, а не чтение — единственная в этом модуле. Нужна потому, что
    учётки заводит apps.users (там живёт admin_service с проверками
    уникальности и хешированием пароля), а колонка ``Employee.user_id``
    принадлежит hr, и писать в неё сосед не вправе.

    Возвращает False, если сотрудника нет или учётка уже занята другим —
    ``user_id`` уникален, и молча переклеивать её с одного человека на
    другого нельзя.

    Сама проверка живёт в ``employee_prefill_service.link_user``: туда же
    ходит HR-форма («подтянуть данные из учётки»), и две реализации правила
    «занятую учётку не переклеиваем» разъехались бы неизбежно — ценой в две
    карточки на одного человека.
    """
    require_service("hr")
    from apps.hr.services.employee_prefill_service import link_user

    return link_user(employee_id, user_id)


def org_ancestors(department_id: int) -> list[dict]:
    """Предки отдела от корня к непосредственному родителю (себя НЕ включая).

    D1 плана: ``path`` — строковый путь вида ``"it.dev.backend"``, а не PG-ltree,
    поэтому предки — это его префиксы (``"it"``, ``"it.dev"``). Берём их одним
    запросом ``path__in``, без рекурсии и без обращения к БД на каждый уровень.
    Порядок результата — от корня вниз (важен для assignee_resolver approvals:
    он поднимается по цепочке согласующих).
    """
    require_service("hr")
    dep = Department.objects.filter(id=department_id).values("path").first()
    if dep is None:
        return []
    parts = dep["path"].split(".")
    prefixes = [".".join(parts[:i]) for i in range(1, len(parts))]
    if not prefixes:
        return []
    by_path = {
        d["path"]: d
        for d in Department.objects.filter(path__in=prefixes).values(*_BRIEF_FIELDS)
    }
    return [by_path[p] for p in prefixes if p in by_path]


def department_subtree_ids(department_ids: list[int]) -> dict[int, list[int]]:
    """Каждый отдел и все его потомки: ``{id: [id, …потомки]}``.

    Потребитель — доски задач (``apps.tasks``, канбан K1.1): задача подотдела
    видна на доске отдела-родителя. Потомок — ``path = P`` или ``path LIKE
    'P.%'``: разделитель «.» обязателен, иначе ``it`` захватил бы ``itops``
    (у ``org_service`` обход идёт без точки намеренно — там другой смысл).
    Неактивные подотделы входят: задачи закрытого подотдела не должны
    пропасть с доски родителя. Неизвестный id в ответ не попадает.
    """
    require_service("hr")
    roots = dict(Department.objects.filter(id__in=list(department_ids))
                 .values_list("id", "path"))
    if not roots:
        return {}
    condition = Q()
    for path in roots.values():
        condition |= Q(path=path) | Q(path__startswith=f"{path}.")
    rows = list(Department.objects.filter(condition).values_list("id", "path"))
    return {
        root_id: [row_id for row_id, row_path in rows
                  if row_path == root_path or row_path.startswith(f"{root_path}.")]
        for root_id, root_path in roots.items()
    }


def _departments_with_active_manager():
    """Отделы, у которых есть действующий глава с учётной записью.

    Один фильтр на ``managed_department_ids`` и ``department_manager_user_ids``:
    кому уходит уведомление «задача пришла в ваш отдел», тот обязан и видеть
    этот отдел как свой — разойдись фильтры, уведомление получил бы человек
    без доступа к задаче.
    """
    return Department.objects.filter(
        is_active=True,
        manager__isnull=False,
        manager__user_id__isnull=False,
        manager__is_deleted=False,
        manager__status=EmployeeStatus.ACTIVE,
    )


def managed_department_ids(user_id: int) -> list[int]:
    """Отделы, которыми руководит пользователь (``Department.manager``).

    Один сотрудник может вести несколько отделов (``manager`` — внешний ключ),
    в том числе отдел, где сам не числится. Уволенный или удалённый глава и
    неактивный отдел не дают ничего. Временные исполнители и замещающие не
    учитываются (мастер-план канбан-досок, K-09).
    """
    require_service("hr")
    return sorted(_departments_with_active_manager()
                  .filter(manager__user_id=user_id)
                  .values_list("id", flat=True))


def department_manager_user_ids(department_ids: list[int]) -> dict[int, int]:
    """``{id отдела: user_id главы}`` — только у отделов с действующим главой.

    Для уведомления главе отдела-получателя при переносе задачи (канбан K1.5).
    """
    require_service("hr")
    ids = list(department_ids)
    if not ids:
        return {}
    return dict(_departments_with_active_manager()
                .filter(id__in=ids)
                .values_list("id", "manager__user_id"))


def notice_user_profile_changed(user_id: int) -> None:
    """Сосед (apps.users) сообщает, что профиль изменился — обновляем копию.

    Вызывается ПОСЛЕ сохранения профиля. Ничего не возвращает: аккаунт —
    владелец идентичности (спека 2026-05-29 §6), и кадровая копия обязана
    догнать его, а не наоборот. Если сотрудника с таким аккаунтом нет —
    обновлять нечего, это нормальный случай (аккаунт админа, внешний
    пользователь).
    """
    require_service("hr")
    from apps.hr.services import identity_sync_service

    employee_id = (Employee.objects
                   .filter(user_id=user_id, is_deleted=False)
                   .values_list("id", flat=True)
                   .first())
    if employee_id is None:
        return
    identity_sync_service.sync_employee(employee_id)


def substitutes_for(position_id: int, on_date: date | None = None) -> list[dict]:
    """Кто по регламенту замещает эту должность на эту дату (HR-FRM-006).

    Контракт для соседнего домена, зафиксированный в
    docs/plans/2026-09-14-group-structure-roadmap.md §6.1: РОВНО три ключа —
    ``position_id`` (должность замещающего), ``kind`` (``primary``/``reserve``),
    ``basis`` (чем оформлено: «Приказ ГД», «Приказ ГД; доверенность на банк»).
    Форма согласована с разработчиком signoff; расширять её в одиночку
    нельзя — лишний ключ здесь становится лишним ключом в чужом коде.

    Отвечает на вопрос «кто ВПРАВЕ подменить», а не «кто подменяет прямо
    сейчас»: отсутствие держателя (отпуск, болезнь) домен `hr` не
    моделирует вовсе, и решение «пора ли звать замещающего» принимает
    вызывающий.

    Действует в контексте ТЕКУЩЕЙ компании, как и остальные функции этого
    модуля: матрица замещения лежит в схеме компании. Чтобы спросить про
    должность другой компании, вызывающий сам входит в её схему через
    ``htqweb.tenancy.db.use_company`` — так же, как он уже делает ради
    ``get_positions_brief``.

    Неизвестная должность — пустой список, а не ошибка: «в этой компании
    такой должности нет» и «замещающих не назначено» для потребителя один и
    тот же ответ «звать некого».
    """
    require_service("hr")
    from apps.hr.services import substitution_service

    rows = substitution_service.active_for_position(position_id, on_date or platform_today())
    return [{"position_id": row.substitute_position_id,
             "kind": row.kind,
             "basis": row.basis}
            for row in rows]


def participant_position() -> dict | None:
    """Должность «Участник (ОСУ)» в ТЕКУЩЕЙ компании — или ``None``.

    Общее собрание участников утверждает назначение директора ДО, бюджет
    группы и крупные сделки (HR-FRM-004, п. 7, 11, 14); маршрут
    согласования ссылается на него обычным ``position_id`` — этим и берёт.
    Держателей резолвит ``resolve_position_users``, как для любой должности.

    Сосед не хардкодит название: оно закреплено ``is_system``, но знать его
    соседу незачем. ``None`` — законный ответ: у дочерних компаний органа
    владельцев в платформе нет, там «участник» — сам холдинг, и решение
    принимает его генеральный директор (кросс-компанейский этап, roadmap §6.2).

    Ровно три ключа — форма закреплена в roadmap §6.1.
    """
    require_service("hr")
    from apps.hr.services import participant_service

    position = participant_service.find_participant()
    if position is None:
        return None
    return {"id": position.id, "title": position.title,
            "is_active": position.is_active}


def positions_by_title(titles: list[str]) -> dict[str, int]:
    """Активные должности компании по точному названию — для сидов и выдачи
    ролей (``bpp_assign_roles``). Название неуникально — берётся первая по id."""
    require_service("hr")
    found: dict[str, int] = {}
    for row in (Position.objects.filter(title__in=titles, is_active=True)
                .order_by("id").values("id", "title")):
        found.setdefault(row["title"], row["id"])
    return found


def mark_serving_subsidiaries(position_ids: list[int], *, dry_run: bool = False) -> dict[int, bool]:
    """Выставить должностям признак ``serves_subsidiaries`` (роли должности
    действуют во всех дочерних компаниях — блок C, ``bpp_group_directors``).

    Идемпотентна: ``{id должности: True}`` — признак выставлен сейчас,
    ``False`` — уже был. Неизвестные и неактивные должности в ответ не
    попадают. ``dry_run`` — тот же ответ без записи. Работает в схеме
    текущей компании (``use_company``)."""
    require_service("hr")
    ids = list(dict.fromkeys(position_ids))
    rows = dict(Position.objects.filter(id__in=ids, is_active=True)
                .values_list("id", "serves_subsidiaries"))
    to_set = [pk for pk, already in rows.items() if not already]
    if to_set and not dry_run:
        Position.objects.filter(id__in=to_set).update(
            serves_subsidiaries=True, updated_at=timezone.now())
    return {pk: pk in set(to_set) for pk in rows}


def payroll_source_state(source_doc: str, source_id: int) -> str | None:
    """Состояние источника позиции «Начислений» (``apps.payroll``):
    ``"approved"`` и т. п.; ``None`` — источника нет (удалён).

    Бухгалтер отмечает «начислено» только по документу, который всё ещё
    утверждён: движок может вернуть утверждённое на доработку. Обучение
    (``trainings``) не согласуется — существующая запись считается
    действующей (``"approved"``)."""
    require_service("hr")
    # Импорт здесь, а не наверху: сервисы кадров сами зовут
    # ``payroll.interface``, а тот — эту функцию.
    if source_doc == "trainings":
        from apps.hr.services import training_service

        return "approved" if training_service.source_exists(source_id) else None
    from apps.hr.services import hr_documents_service

    return hr_documents_service.payroll_source_state(source_doc, source_id)
