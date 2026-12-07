"""Бизнес-метрики учётных записей.

Собирается по расписанию через ``apps.core.metrics`` — см. докстринг там.
Обращается только к своим моделям (правило изоляции аппок).

``users_superusers`` — не про «сколько», а про «изменилось ли». Уровень («три
администратора») это норма, которая держится месяцами; событие — переход.
Поэтому правило алерта построено на ``changes()``, а не на пороге, ровно по
рецепту из шапки ``rules.yml``.

Гейдж уровня выбран сознательно вместо подсчёта событий в журнале аудита:
запись в аудит появляется только при выдаче прав через админ-API, а гейдж
ловит любой путь — ``manage.py createsuperuser``, ETL, прямой SQL.

Неудачные входы здесь отсутствуют: ``views.obtain_token`` при отказе не пишет
ни строки в базу (и не должен — эндпоинт неаутентифицированный, запись на
каждую попытку превратила бы его в усилитель отказа). Всплеск подбора ловится
по логам правилом ``htqweb-auth-failed-burst``.

``htqweb_page_*`` (волна 6, п.4) — статистика открытий страниц из
``PageViewDaily``: ``page_views_today`` (открытий за сегодня),
``page_users_today`` (разных людей за сегодня) и ``page_users_week`` (разных
людей за 7 дней — сегодня и 6 предыдущих), все с метками ``company`` и
``route``. День — по поясу платформы (``platform_today``). ``users`` — общая
аппка, сборщик зовёт её ``collect()`` один раз, поэтому метку ``company``
ставит она сама, как ``apps/access/metrics.py``. Экспортируются только
шаблоны текущего ``page_routes.PAGE_ROUTES``: строки по снятым шаблонам
доживают в таблице до уборки, но в Prometheus не попадают. Дневные — только
ненулевые пары; недельная — полная сетка «шаблон × компания, у которой за
неделю была хоть одна строка» с нулями, иначе панель «Неиспользуемые
страницы» не увидела бы нуля. Компании сетки — из тех же строк, а не из
``companies.interface``: выключенный сосед не должен ронять сбор метрик
``users``. Ключи есть в результате всегда, даже с пустыми ``values``.
``require_service`` здесь не зовётся — наблюдаемость переживает выключенный
домен.
"""
from __future__ import annotations

from datetime import date, timedelta

from django.db import DatabaseError
from django.db.models import Count, Sum
from django.utils import timezone

from htqweb.fallback import fallback
from htqweb.platform_time import platform_today

from .models import PageViewDaily, User, UserStatus
from .page_routes import PAGE_ROUTE_SET, PAGE_ROUTES

# Сколько часов заявка на регистрацию может ждать модерации, прежде чем это
# станет поводом сказать вслух. Двое суток — это «прошли выходные».
PENDING_STALE_HOURS = 48

_PAGE_LABELS = ["company", "route"]
#: Окно недельной метрики: сегодня и шесть предыдущих дней.
WEEK_DAYS = 7


def _page_metrics(today: date) -> dict:
    """Три метрики ``htqweb_page_*`` на день ``today`` — ровно два запроса."""
    day_rows = list(
        PageViewDaily.objects.filter(date=today)
        .values("company_slug", "route")
        .annotate(views=Sum("views"), users=Count("user_id", distinct=True)))
    week_rows = list(
        PageViewDaily.objects
        .filter(date__gte=today - timedelta(days=WEEK_DAYS - 1), date__lte=today)
        .values("company_slug", "route")
        .annotate(users=Count("user_id", distinct=True)))

    day_known = [row for row in day_rows if row["route"] in PAGE_ROUTE_SET]
    # Компании сетки — по ЛЮБЫМ строкам окна, в т.ч. по снятым шаблонам.
    companies = sorted({row["company_slug"] for row in week_rows})
    users_by = {(row["company_slug"], row["route"]): row["users"]
                for row in week_rows if row["route"] in PAGE_ROUTE_SET}

    return _page_entries(
        views_today=[((row["company_slug"], row["route"]), row["views"]) for row in day_known],
        users_today=[((row["company_slug"], row["route"]), row["users"]) for row in day_known],
        users_week=[((company, route), users_by.get((company, route), 0))
                    for company in companies for route in PAGE_ROUTES],
    )


def _page_entries(*, views_today: list, users_today: list, users_week: list) -> dict:
    return {
        "page_views_today": {
            "help": "Открытий страниц сегодня (день по поясу платформы)",
            "labels": list(_PAGE_LABELS),
            "values": views_today,
        },
        "page_users_today": {
            "help": "Разных пользователей, открывавших страницу сегодня",
            "labels": list(_PAGE_LABELS),
            "values": users_today,
        },
        "page_users_week": {
            "help": ("Разных пользователей, открывавших страницу за 7 дней "
                     "(сегодня и 6 предыдущих)"),
            "labels": list(_PAGE_LABELS),
            "values": users_week,
        },
    }


def collect() -> dict:
    now = timezone.now()

    by_status = [((row["status"],), row["n"]) for row in
                 User.objects.values("status").annotate(n=Count("id"))]

    pending_stale = User.objects.filter(
        status=UserStatus.PENDING,
        date_joined__lt=now - timezone.timedelta(hours=PENDING_STALE_HOURS),
    ).count()

    superusers = User.objects.filter(
        is_superuser=True, status=UserStatus.ACTIVE).count()

    result = {
        "users": {
            "help": "Учётные записи по статусам",
            "labels": ["status"],
            "values": by_status,
        },
        "users_pending_stale": {
            "help": ("Заявки на регистрацию, ждущие модерации дольше %d ч"
                     % PENDING_STALE_HOURS),
            "values": [((), pending_stale)],
        },
        "users_superusers": {
            "help": "Активные суперпользователи",
            "values": [((), superusers)],
        },
    }
    # Сбой метрик страниц (чаще всего — код выкачен, а users/0006 ещё не
    # применена) не должен гасить прежние метрики users: сборщик ловит
    # исключение на всю аппку, и правила на htqweb_users* с noDataState: OK
    # молча «позеленели» бы. Ключи страниц остаются пустыми, подмена — громкая.
    try:
        result.update(_page_metrics(platform_today()))
    except DatabaseError as exc:
        result.update(fallback(
            "users.metrics.page_collect_failed",
            _page_entries(views_today=[], users_today=[], users_week=[]),
            reason="метрики открытий страниц не собраны (нет таблицы users_pageviewdaily?)",
            exc=exc,
        ))
    return result
