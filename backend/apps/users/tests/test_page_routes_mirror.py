"""Бэкендовый белый список шаблонов совпадает с фронтовым литералом (волна 6, п.4).

``apps/users/page_routes.py`` — копия ``frontend/src/lib/pageViews/pageRoutes.ts``
(спека волны 6 §2.2 AC-17). Фронтовый файл разбирается тем же регулярным
выражением, что и его vitest-тест (§2.1 п.1): ищется именно объявление
``export const PAGE_ROUTES`` — само слово может встретиться и в шапке.

Пропуск — только без каталога ``frontend`` (тесты в образе бэкенда): сам
файл при наличии каталога обязан быть, иначе — падение, а не пропуск.
"""

import re
from pathlib import Path

import pytest
from django.conf import settings

from apps.users import page_routes

MIRROR = (Path(settings.BASE_DIR).parent / "frontend" / "src" / "lib"
          / "pageViews" / "pageRoutes.ts")
FRONTEND_DIR = MIRROR.parent.parent.parent.parent

LITERAL_RE = re.compile(r"export const PAGE_ROUTES[^=]*=\s*\[(.*?)\];", re.DOTALL)

pytestmark = pytest.mark.skipif(not FRONTEND_DIR.is_dir(), reason="нет каталога frontend")


def _literal_groups() -> list[str]:
    return LITERAL_RE.findall(MIRROR.read_text(encoding="utf-8"))


def test_single_literal():
    assert len(_literal_groups()) == 1


def test_literal_has_only_quoted_routes():
    (group,) = _literal_groups()
    residue = re.sub(r"'[^'\n]*'", "", group)
    assert re.fullmatch(r"[\s,]*", residue), (
        f"в массиве PAGE_ROUTES есть что-то кроме строк и запятых: {residue.strip()!r}")


def test_backend_copy_equals_frontend_literal():
    (group,) = _literal_groups()
    frontend = tuple(re.findall(r"'([^'\n]*)'", group))
    assert frontend == page_routes.PAGE_ROUTES, (
        "backend/apps/users/page_routes.py разошёлся с pageRoutes.ts: "
        f"только во фронте — {sorted(set(frontend) - set(page_routes.PAGE_ROUTES))}, "
        f"только в бэкенде — {sorted(set(page_routes.PAGE_ROUTES) - set(frontend))}")


def test_sorted_unique_and_set():
    assert list(page_routes.PAGE_ROUTES) == sorted(set(page_routes.PAGE_ROUTES))
    assert page_routes.PAGE_ROUTE_SET == frozenset(page_routes.PAGE_ROUTES)
