"""Публичный API аппки companies для ДРУГИХ аппок.

Единственный способ, которым сосед имеет право обращаться к реестру
компаний. Прямой импорт apps.companies.models из другой аппки запрещён и
ловится apps/core/tests/test_app_isolation.py.

Отличие от остальных interface-модулей платформы: здесь НЕ вызывается
require_service("companies"). Реестр компаний — фундамент, а не отключаемый
домен: без него нельзя ни зарезолвить поддомен, ни выбрать схему, поэтому
его выключение означало бы отказ всей платформы, а не деградацию одного
сервиса. Строка ServiceStatus для него всё равно заводится (KNOWN_SERVICES),
чтобы админка и метрики видели полный список.

Кэш на 5 секунд — тот же приём и тот же TTL, что у
apps.core.services.service_status: резолв дёргается на КАЖДЫЙ запрос
(CompanyContextMiddleware), и ходить за ним в БД каждый раз незачем.
Fail-open по кэшу: недоступный Redis не должен ронять весь трафик.

Пространства имён ключей кэша обязаны быть непересекающимися. Ключ
``company:slug:{slug}`` намеренно несёт статический сегмент "slug", а не
голый ``company:{slug}`` — иначе slug компании, совпавший со статическим
ключом другой функции (например, компания с slug "active"), читал бы или
писал чужую запись кэша и подменял бы там тип значения (dict вместо list
или наоборот) без единой ошибки. ``company:member:{user_id}``,
``company:login:{user_id}`` и
``company:module:{slug}:{app_label}`` от такой коллизии защищены тем, что
двоеточие в slug запрещено валидатором (SLUG_VALIDATOR в models.py), а
user_id — int, а не пользовательская строка.
"""

from __future__ import annotations

import logging
from urllib.parse import urlsplit

from django.conf import settings
from django.core.cache import cache

from .models import Company, CompanyKind, CompanyMembership, CompanyModule, CompanyStatus

logger = logging.getLogger(__name__)

_CACHE_TTL = 5


def _cached(key: str, producer):
    try:
        hit = cache.get(key)
    except Exception:
        logger.warning("cache.get failed for key %s; falling back to DB", key,
                       exc_info=True)
        hit = None
    if hit is None:
        hit = producer()
        try:
            cache.set(key, hit, _CACHE_TTL)
        except Exception:
            logger.warning("cache.set failed for key %s; continuing without cache",
                           key, exc_info=True)
    return hit


def _serialize(company: Company) -> dict:
    return {
        "id": company.id,
        "slug": company.slug,
        "subdomain": company.subdomain,
        "name": company.name,
        "kind": company.kind,
        "status": company.status,
        # Готовый предикат, чтобы потребителю не требовался импорт
        # CompanyStatus: enum — деталь модели, и её протечка за границу аппки
        # ломает то же правило, что и прямой импорт apps.<other>.models.
        "is_active": company.status == CompanyStatus.ACTIVE,
        "country": company.country,
        "parent_slug": company.parent.slug if company.parent_id else None,
        # Где ведётся БЗО этой компании (решение 19.10): его читает
        # CompanyContextMiddleware на каждом запросе, поэтому — в кэше строки.
        "bpp_data_company": (company.bpp_data_company.slug
                             if company.bpp_data_company_id else None),
    }


def get_company(slug: str) -> dict | None:
    """Строка реестра по slug, или None если такой компании нет."""
    def produce():
        company = (Company.objects.select_related("parent", "bpp_data_company")
                   .filter(slug=slug).first())
        return _serialize(company) if company else {}

    found = _cached(f"company:slug:{slug}", produce)
    return found or None


def resolve_host_label(label: str) -> dict | None:
    """Строка реестра по МЕТКЕ ХОСТА (первая часть поддомена), или None.

    Порядок: сначала псевдоним (``subdomain``), затем слаг — и только у
    компании, у которой псевдонима нет. Так у каждой компании ровно один
    канонический хост: будь доступны оба, у одной компании было бы два
    origin'а, а значит два раздельных ``localStorage`` и два токена.

    Кэш живёт те же 5 секунд, что и ``get_company``; явного сброса нет —
    смена псевдонима вступает в силу не позже чем через 5 с.
    """
    def produce():
        company = (Company.objects.select_related("parent", "bpp_data_company")
                   .filter(subdomain=label).first())
        if company is None:
            company = (Company.objects.select_related("parent", "bpp_data_company")
                       .filter(slug=label, subdomain__isnull=True).first())
        return _serialize(company) if company else {}

    found = _cached(f"company:label:{label}", produce)
    return found or None


def public_url(slug: str) -> str | None:
    """Адрес компании для ссылок, уходящих наружу: https://<метка>.<корень>.

    Корень берётся из ``PUBLIC_BASE_URL`` (https://htq.group → htq.group).
    Нужен там, где ссылка ведёт на страницу, читающую таблицы КОМПАНИИ:
    на голом домене контекста компании нет, и такая страница не найдёт
    ничего. Пусто — вызывающий остаётся на своём прежнем поведении.
    """
    # require_service здесь НЕ зовётся намеренно: реестр компаний —
    # фундамент, а не отключаемый домен (докстринг модуля).
    base = (settings.PUBLIC_BASE_URL or "").strip()
    if not base:
        return None
    company = get_company(slug)
    if company is None:
        return None
    parts = urlsplit(base)
    # Без схемы (``htq.group``) urlsplit кладёт всё в path, и адрес вышел
    # бы ``://acme.`` — такой ссылке лучше не быть вовсе: вызывающий
    # откатится на прежний источник (блок I.2, B2).
    if not parts.scheme or not parts.netloc:
        return None
    label = company["subdomain"] or company["slug"]
    return f"{parts.scheme}://{label}.{parts.netloc}"


def is_holding(slug: str) -> bool:
    """Компания этого слага — холдинг (владеет долями остальных).

    Предикат, а не выдача ``kind`` наружу: ``CompanyKind`` — деталь модели, и
    её протечка за границу аппки ломает то же правило, что прямой импорт
    чужих моделей. Ровно та же причина, по которой рядом отдаётся готовый
    ``is_active``, а не сырой ``status``.

    Неизвестный слаг — False, а не исключение: спрашивающий уже получил
    компанию из контекста запроса, и «такой компании нет» значит для него
    ровно «не холдинг».
    """
    company = get_company(slug)
    return bool(company and company["kind"] == CompanyKind.HOLDING)


def ancestor_slugs(slug: str, *, include_archived: bool = False) -> list[str]:
    """Компании ВЫШЕ ``slug`` по дереву владения, ближайшая первой.
    Неизвестный слаг и компания без родителя — ``[]``.

    Единственное правило обхода вверх на платформу (сведение 04.10 двух
    одноимённых функций — B8.1 Руслана и задачи 9.4):

    * по умолчанию — только ДЕЙСТВУЮЩИЕ: архивная компания в ответ не
      попадает, но обход идёт через неё дальше (выше может стоять
      действующий холдинг). Так её зовёт согласование между компаниями
      (B8.1: этап маршрута дочерней вправе ссылаться на должность своей или
      вышестоящей компании) и ``bpp_configure_routes``;
    * ``include_archived=True`` — все предки, решение «чьи роли действуют»
      принимает вызывающий: так её зовёт наследование ролей обслуживающих
      должностей (``access.services.inheritance.ancestors_of``).

    Цикл в данных (``Company.parent`` — self-FK без проверки ацикличности,
    цикл заводится прямым ``UPDATE``) обрывается на уже пройденном слаге —
    разрешение прав идёт на каждом гейтуемом запросе и не должно виснуть.
    Каждая ступень — ``get_company`` (кэш 5 с).
    """
    out: list[str] = []
    seen = {slug}
    row = get_company(slug)
    cursor = row.get("parent_slug") if row else None
    while cursor is not None and cursor not in seen:
        seen.add(cursor)
        row = get_company(cursor)
        if include_archived or (row is not None and row["is_active"]):
            out.append(cursor)
        if row is None:
            break
        cursor = row.get("parent_slug")
    return out


def active_company_slugs(*, fresh: bool = False) -> list[str]:
    """Slug'и всех действующих компаний, в алфавитном порядке.

    Порядок стабильный намеренно: этот список задаёт порядок веток в
    UNION ALL-представлениях схемы holding, и его дрожание заставляло бы
    представления пересоздаваться без причины.

    ``fresh=True`` обходит кэш. Нужен пересборке представлений: она идёт
    сразу после создания или архивации компании, и пятисекундный кэш отдал
    бы ей список БЕЗ этой компании — представление собралось бы без неё
    молча, без ошибки и без следа в логе.
    """
    def produce():
        return sorted(
            Company.objects.filter(status=CompanyStatus.ACTIVE)
            .values_list("slug", flat=True)
        )

    if fresh:
        return produce()
    return _cached("company:active", produce)


def migratable_company_slugs(*, fresh: bool = False) -> list[str]:
    """Slug'и компаний, чьи схемы доводит ``migrate_companies``, по алфавиту:
    все действующие и архивные со схемой (спека архива §8.1).

    Архивные — потому что схема архивной компании обязана идти в ногу с
    кодом, иначе после первой же новой миграции её нельзя ни прочесть
    (архив — только чтение), ни восстановить (``restore_company`` упадёт на
    пересборке сводок). Сводки холдинга по-прежнему только по действующим —
    ``active_company_slugs``.

    Архивная строка без схемы пропускается: мигрировать в ней нечего, а
    ``SchemaMissing`` на ней уронил бы ``migrate_companies`` ПОСЛЕ сноса
    представлений ``holding`` — и группа осталась бы без сводок из-за
    строки, которую оператор как раз спрятал архивом (осиротевшая строка
    после отката ``company_create``). Действующая без схемы — наоборот,
    остаётся в списке: для неё громкое падение команды и есть нужный сигнал,
    как и до архива.
    """
    def produce():
        rows = Company.objects.values_list("slug", "status")
        return sorted(
            slug for slug, status in rows
            if status == CompanyStatus.ACTIVE or schema_exists(slug)
        )

    if fresh:
        return produce()
    return _cached("company:migratable", produce)


def is_archived(slug: str) -> bool:
    """Компания этого слага в архиве. Незаведённый slug — ``False``.

    Для ``@company_task`` (``htqweb/tenancy/celery.py``): задача архивной
    компании не выполняется. Незаведённый slug — не архив намеренно: молча
    пропустить опечатку значило бы спрятать её; её уронит тот, кто полезет
    в схему.
    """
    company = get_company(slug)
    return bool(company) and not company["is_active"]


def bpp_data_company(slug: str) -> str | None:
    """Слаг компании, где ведётся БЗО ``slug`` (решение 19.10), или ``None`` —
    БЗО ведётся у самой компании."""
    company = get_company(slug)
    return company.get("bpp_data_company") if company else None


def companies_delegating_bpp_to(slug: str) -> list[str]:
    """Действующие компании, чьё БЗО ведётся в ``slug``, по алфавиту."""
    return sorted(
        Company.objects.filter(bpp_data_company__slug=slug, status=CompanyStatus.ACTIVE)
        .values_list("slug", flat=True)
    )


def user_company_slugs(user_id: int) -> list[str]:
    """Компании, в которых пользователь числится, — и со входом, и без.

    «Без входа» (``CompanyMembership.login_allowed=False``) — тоже участник:
    его видно в составе компании, ему идут уведомления и выдаются роли.
    Можно ли ВОЙТИ, решает ``user_may_enter_company``.
    """
    return _cached(
        f"company:member:{user_id}",
        lambda: sorted(
            CompanyMembership.objects.filter(user_id=user_id)
            .values_list("company__slug", flat=True)
        ),
    )


def _login_company_slugs(user_id: int) -> list[str]:
    """Компании, куда пользователю разрешён вход."""
    return _cached(
        f"company:login:{user_id}",
        lambda: sorted(
            CompanyMembership.objects.filter(user_id=user_id, login_allowed=True)
            .values_list("company__slug", flat=True)
        ),
    )


def forget_user_memberships(user_id: int) -> None:
    """Сбросить кэш членств пользователя после их правки."""
    try:
        cache.delete_many([f"company:member:{user_id}", f"company:login:{user_id}"])
    except Exception:  # кэш живёт 5 с; недоступный Redis не помеха
        logger.warning("cache.delete_many failed for memberships of user %s",
                       user_id, exc_info=True)


def active_member_ids(slug: str) -> list[int]:
    """Id участников компании, чья УЧЁТКА действует, по возрастанию.

    Обратная сторона ``user_company_slugs``: там «в каких компаниях этот
    человек», здесь «какие люди в этой компании». Понадобилась переносу
    базовой роли (``manage.py access_backfill_basic``, блок I задача 4,
    раунд правок 1): ``apps.access`` обязана спросить состав компании у
    соседа, а не собирать его запросом к ``CompanyMembership``
    (``apps/core/tests/test_app_isolation.py``).

    Два условия, а не одно: строка ``CompanyMembership`` И действующая
    учётка. Членство переживает увольнение — строку никто не снимает
    автоматически, — и выдавать права по нему одному значило бы раздать их
    отключённым и неподтверждённым учёткам. Статус считает
    ``membership_service.list_memberships`` через ``apps.users.interface``:
    знания об enum статусов пользователя в этой аппке нет и не должно быть.

    БЕЗ кэша, в отличие от соседей выше: список запрашивают команды переноса
    и администрирования, а не горячий путь запроса, зато устаревший на пять
    секунд состав компании означал бы «кому-то не выдали права, и никто не
    заметил».
    """
    from apps.companies.services import membership_service

    company = Company.objects.filter(slug=slug).first()
    if company is None:
        return []
    return sorted(row["user_id"] for row in membership_service.list_memberships(company)
                  if row["is_active"])


def login_members(slug: str) -> list[dict]:
    """Участники компании, которые могут в неё ВОЙТИ: членство со входом
    (``login_allowed=True``) и действующая учётка, по возрастанию ``user_id``.

    Строка — ровно ``user_id``, ``username``, ``full_name``, ``email``: краткие
    данные учётки ``membership_service.list_memberships`` уже собрала одним
    ``get_users_brief``, и вызывающему (поиск получателей файла отдела —
    ``apps/hr/services/department_file_share_service.py``) второй запрос за
    ними не нужен. Это один вызов на весь состав вместо
    ``user_may_enter_company`` на каждого кандидата.

    Без кэша, как ``active_member_ids``: устаревший на 5 секунд состав дал бы
    доступ тому, у кого вход уже закрыт. Неизвестная компания — ``[]``.
    """
    from apps.companies.services import membership_service

    company = Company.objects.filter(slug=slug).first()
    if company is None:
        return []
    rows = [row for row in membership_service.list_memberships(company)
            if row["is_active"] and row["login_allowed"]]
    return [
        {"user_id": row["user_id"], "username": row["username"],
         "full_name": row["full_name"], "email": row["email"]}
        for row in sorted(rows, key=lambda r: r["user_id"])
    ]


def user_may_enter_company(user_id: int, slug: str) -> bool:
    """Пускать ли пользователя в компанию ``slug``.

    Единственное место, где решается «пускать ли пользователя в компанию» —
    им пользуется ``apps.users.views._company_slug_for_token``, общий шаг
    ОБЕИХ дверей выдачи токена (``obtain_token`` — вход по паролю, и
    ``refresh_token`` — обмен refresh-cookie), и любой будущий вызывающий,
    которому нужен тот же вопрос. Для действующей компании ответ — членство
    (``CompanyMembership``); для архивной — см. ниже. Когда появятся роли
    (должность из HR как носитель прав) и механизм для не-сотрудников, это
    тело обрастёт условиями, а сигнатура и место вызова останутся прежними —
    вызывающему не придётся ничего переписывать.

    Архивную компанию (спека docs/plans/2026-09-25-archive-read-only-spec.md
    §6.1) читает только суперпользователь, и членство ему для этого не
    нужно: заводить его в архив некому и незачем. Участникам архива — нет.

    Участник без входа (``login_allowed=False``, решение 19.10) числится в
    компании, но токена на её поддомен не получает.
    """
    company = get_company(slug)
    if company is None:
        return False
    if not company["is_active"]:
        from apps.users import interface as users

        return users.is_superuser(user_id)
    return slug in _login_company_slugs(user_id)


def default_company_slug(user_id: int) -> str | None:
    """Компания, куда пользователя пускать сразу после входа.

    Только действующая: архивная по умолчанию увела бы человека после входа
    в 404 (спека архива §6.2).
    """
    row = (CompanyMembership.objects
           .filter(user_id=user_id, company__status=CompanyStatus.ACTIVE,
                   login_allowed=True)
           .order_by("-is_default", "company__slug")
           .values_list("company__slug", flat=True)
           .first())
    return row


def schema_exists(slug: str) -> bool:
    """Есть ли у компании ФИЗИЧЕСКАЯ схема.

    Строка реестра и схема — разные факты (осиротевшая строка после
    неудачного отката ``company_create``, см. CLAUDE.md). ``SET search_path``
    молча принимает несуществующую схему, и запросы уходят в ``public`` —
    поэтому команда, входящая в схему по slug, обязана спросить это до входа.
    """
    from apps.companies.services import schema_service
    return schema_service.schema_exists(slug)


def module_enabled(slug: str, app_label: str) -> tuple[bool, str]:
    """Включён ли модуль у компании. Отсутствие строки означает «включён»."""
    def produce():
        row = (CompanyModule.objects
               .filter(company__slug=slug, app_label=app_label)
               .values("enabled", "message")
               .first())
        if row is None:
            return (True, "")
        return (row["enabled"], row["message"] if not row["enabled"] else "")

    return _cached(f"company:module:{slug}:{app_label}", produce)


def descendant_slugs(slug: str) -> list[str]:
    """Слаги ДЕЙСТВУЮЩИХ компаний ниже ``slug`` по дереву владения, по
    алфавиту (любой глубины; цикл в ``parent`` обход не вешает). Дерево
    строится по всем компаниям: архивный промежуточный предок обход не
    обрывает (роли через него наследуются, ``access.services.inheritance``),
    фильтр «действующая» — только к результату."""
    parents = dict(Company.objects.values_list("slug", "parent__slug"))
    active = set(active_company_slugs(fresh=True))
    below = []
    for item in parents:
        if item == slug or item not in active:
            continue
        seen = {item}
        cursor = parents.get(item)
        while cursor is not None and cursor not in seen:
            if cursor == slug:
                below.append(item)
                break
            seen.add(cursor)
            cursor = parents.get(cursor)
    return sorted(below)


def grant_membership(slug: str, user_id: int, *, login_allowed: bool = True) -> bool:
    """Членство пользователя в компании (``True`` — создано, ``False`` —
    уже было). Та же точка логики, что у ``company_grant`` (с базовой ролью).
    ``login_allowed=False`` — участник без входа (решение 19.10); уже
    существующее членство не меняется. Неизвестный слаг — ``LookupError``."""
    from apps.companies.services import membership_service

    company = Company.objects.filter(slug=slug).first()
    if company is None:
        raise LookupError(f"Компания {slug!r} не найдена")
    created = membership_service.grant_membership(company, user_id,
                                                  login_allowed=login_allowed)
    forget_user_memberships(user_id)
    return created


def missing_member_ids(slug: str, user_ids) -> list[int]:
    """Из ``user_ids`` — те, у кого ещё нет членства в компании ``slug``."""
    from apps.companies.services import membership_service

    company = Company.objects.filter(slug=slug).first()
    if company is None:
        return sorted(set(user_ids))
    return membership_service.user_ids_missing_membership(company, user_ids)
