"""Сторож дашборда «Использование страниц» (волна 6, п.4).

Спека ``docs/plans/2026-12-07-review-fixes-wave6-spec.md`` §2.3 п.5,
AC-13, AC-14, AC-17. Общий сторож тенантных панелей
(``test_tenant_metrics_on_dashboards_follow_the_company_variable``) метрики
``users`` не видит — метку ``company`` у них ставит сама аппка, — поэтому у
дашборда свой сторож. Главное правило: серии ``htqweb_*`` отдают два процесса
(``backend-web`` и ``backend-asgi``), поэтому КАЖДОЕ вхождение метрики сначала
сворачивается ``max by (company, route)`` с фильтром ``$company`` — иначе
``sum``/``topk``/``count`` удвоили бы числа.

Проверки — чистые функции (``expr_violations``, ``stat_violations``), чтобы
синтетика AC-17 шла без файла. Без каталога ``infra/logging`` (запуск не с
хоста) тесты файла пропускаются, синтетика — нет.
"""

from __future__ import annotations

import json
import re
from pathlib import Path

import pytest
from django.conf import settings

INFRA = Path(settings.BASE_DIR).parent / "infra" / "logging"
DASHBOARD = INFRA / "grafana-dashboards" / "htqweb-usage.json"
RULES = INFRA / "grafana-provisioning" / "alerting" / "rules.yml"

NAMES = ("htqweb_page_views_today", "htqweb_page_users_today", "htqweb_page_users_week")
DATASOURCE = {"type": "prometheus", "uid": "prometheus"}
VARIABLE_QUERY = "label_values(htqweb_page_users_week, company)"

# Выражения панелей спеки §2.3 п.5 — синтетика «проходит» (AC-17).
SPEC_EXPRS = (
    'sum(max by (company, route) (htqweb_page_views_today{company=~"$company"})) or vector(0)',
    'count(sum by (route) (max by (company, route) (htqweb_page_users_week{company=~"$company"})) > 0) or vector(0)',
    'count(sum by (route) (max by (company, route) (htqweb_page_users_week{company=~"$company"})) == 0) or vector(0)',
    'topk(20, sum by (route) (max by (company, route) (htqweb_page_views_today{company=~"$company"})))',
    'topk(20, sum by (route) (max by (company, route) (htqweb_page_users_today{company=~"$company"})))',
    'topk(20, sum by (route) (max by (company, route) (htqweb_page_users_week{company=~"$company"})) > 0)',
    'sum by (route) (max by (company, route) (htqweb_page_users_week{company=~"$company"})) == 0',
    'sum(max by (company, route) (htqweb_page_views_today{company=~"$company"}))',
)


def expr_violations(expr: str) -> list[str]:
    """Вхождения метрик ``NAMES`` вне свёртки ``max by (company, route)`` с фильтром."""
    problems = []
    for name in NAMES:
        occurrences = len(re.findall(rf"\b{name}\b", expr))
        folded = len(re.findall(
            rf'max by \(company, route\) \({name}\{{[^}}]*company=~"\$company"[^}}]*\}}\)',
            expr))
        if occurrences != folded:
            problems.append(f"{name}: вхождений {occurrences}, свёрнуто {folded} — {expr}")
    return problems


def stat_violations(panel: dict) -> list[str]:
    """Stat с ``count(`` обязан кончаться на ``or vector(0)``: пустой count — «No data»."""
    if panel.get("type") != "stat":
        return []
    return [
        f"{panel.get('title', '?')}: count без or vector(0) — {target['expr']}"
        for target in panel.get("targets") or []
        if "count(" in target.get("expr", "")
        and not target["expr"].rstrip().endswith("or vector(0)")
    ]


def walk(panels):
    """Все панели, включая вложенные в строки."""
    for panel in panels:
        yield panel
        yield from walk(panel.get("panels") or [])


def _skip_without_infra():
    if not INFRA.is_dir():
        pytest.skip("infra/logging не смонтирован (запуск не с хоста)")


def _dashboard() -> dict:
    _skip_without_infra()
    return json.loads(DASHBOARD.read_text(encoding="utf-8"))


def _targets(dash: dict):
    for panel in walk(dash.get("panels") or []):
        for target in panel.get("targets") or []:
            yield panel, target


def test_dashboard_valid_json_and_uid():
    assert _dashboard()["uid"] == "htqweb-usage"


def test_company_variable():
    (var,) = [v for v in _dashboard()["templating"]["list"] if v["name"] == "company"]
    assert var["type"] == "query"
    assert var["definition"] == VARIABLE_QUERY
    assert var["query"]["query"] == VARIABLE_QUERY
    assert var["datasource"] == DATASOURCE
    assert var["includeAll"] is True
    assert var["multi"] is True
    assert var["allValue"] == ".*"


def test_every_series_folded_and_filtered():
    exprs = [target["expr"] for _, target in _targets(_dashboard()) if target.get("expr")]
    assert exprs
    problems = [p for expr in exprs for p in expr_violations(expr)]
    assert problems == []
    joined = "\n".join(exprs)
    for name in NAMES:
        assert name in joined, name


def test_count_stats_end_with_vector_zero():
    problems = [p for panel in walk(_dashboard()["panels"]) for p in stat_violations(panel)]
    assert problems == []


def test_unused_pages_panel():
    assert [target["expr"] for _, target in _targets(_dashboard())
            if "htqweb_page_users_week" in target.get("expr", "")
            and "== 0" in target["expr"]]


def test_datasource_and_ids():
    dash = _dashboard()
    panels = list(walk(dash["panels"]))
    for panel in panels:
        if "datasource" in panel:
            assert panel["datasource"]["uid"] == "prometheus", panel.get("title")
    for panel, target in _targets(dash):
        assert target["datasource"]["uid"] == "prometheus", panel.get("title")
    ids = [panel["id"] for panel in panels]
    assert len(ids) == len(set(ids))


def test_rules_untouched():
    _skip_without_infra()
    assert "htqweb_page_" not in RULES.read_text(encoding="utf-8")


def test_guard_rejects_synthetic():
    assert expr_violations(
        'sum by (route) (htqweb_page_users_week{company=~"$company"})')
    assert expr_violations(
        'sum(max by (company, route) (htqweb_page_views_today{company=~"$company"}))'
        ' + sum(htqweb_page_views_today{company=~"$company"})')
    assert stat_violations({"type": "stat", "targets": [{"expr": (
        'count(max by (company, route) (htqweb_page_users_week{company=~"$company"}) == 0)')}]})
    for expr in SPEC_EXPRS:
        assert expr_violations(expr) == [], expr
