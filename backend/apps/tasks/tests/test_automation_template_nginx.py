"""Шлюз для ссылок на шаблоны автоматизации (волна 4, п.12, R4.3; спека §2.3
п.9, AC-31, AC-32).

Читает ``infra/nginx/default.conf`` текстом: живого nginx в pytest нет. Без
файла (образ backend без каталога ``infra``) — ``skip``, как
``apps/hr/tests/test_file_share_nginx.py``.
"""

from __future__ import annotations

import re
from pathlib import Path

import pytest
from django.conf import settings

ROOT = Path(settings.BASE_DIR).parent
NGINX = ROOT / "infra" / "nginx" / "default.conf"
TOKEN = "AbC-dEf_0123456789abcdefghijklmnopqrstuvwx"

pytestmark = pytest.mark.skipif(not NGINX.exists(), reason="нет infra/nginx/default.conf")


def _conf() -> str:
    return NGINX.read_text(encoding="utf-8")


def _block(text: str, header: str) -> str:
    """Блок от строки ``header`` до парной закрывающей скобки."""
    start = text.index(header)
    depth = 0
    for i in range(text.index("{", start), len(text)):
        if text[i] == "{":
            depth += 1
        elif text[i] == "}":
            depth -= 1
            if depth == 0:
                return text[start : i + 1]
    raise AssertionError(f"незакрытый блок {header}")


def _map_rules() -> list[tuple[str, str]]:
    mapping = _block(_conf(), "map $request_uri $tender_portal_uri")
    rules = []
    for line in mapping.splitlines():
        match = re.match(r'\s*"~(\S+)"\s+(\S+);', line)
        if match:
            rules.append((match.group(1), match.group(2)))
    return rules


def _apply(uri: str) -> str:
    """Перевод правил ``map`` в Python ``re``: первое совпадение побеждает."""
    for pattern, replacement in _map_rules():
        found = re.match(pattern.replace("(?<tender_rest>", "(?P<tender_rest>"), uri)
        if found:
            return replacement.replace("$tender_rest", found.group("tender_rest") or "")
    return uri


def test_map_masks_template_paths():
    mapping = _block(_conf(), "map $request_uri $tender_portal_uri")
    default_at = mapping.index("default")
    for pattern in ('"~^/api/tasks/v1/automation-templates/shared/[^/?]+(?<tender_rest>/[^?]*)?"',
                    '"~^/tasks/automation/shared/[^/?]+(?<tender_rest>/[^?]*)?"'):
        assert pattern in mapping, pattern
        assert mapping.index(pattern) < default_at, pattern
    assert "/api/tasks/v1/automation-templates/shared/***$tender_rest;" in mapping
    assert "/tasks/automation/shared/***$tender_rest;" in mapping
    assert _apply(f"/api/tasks/v1/automation-templates/shared/{TOKEN}/copy") == (
        "/api/tasks/v1/automation-templates/shared/***/copy")
    assert _apply(f"/api/tasks/v1/automation-templates/shared/{TOKEN}") == (
        "/api/tasks/v1/automation-templates/shared/***")
    assert _apply(f"/tasks/automation/shared/{TOKEN}?x=1") == "/tasks/automation/shared/***"
    for neighbour in ("/api/tasks/v1/automation-templates/5/share",
                      "/api/tasks/v1/boards/automation/7"):
        assert _apply(neighbour) == neighbour


def test_template_locations():
    conf = _conf()
    api = _block(conf, "location ^~ /api/tasks/v1/automation-templates/shared/ ")
    assert re.search(r"access_log \S+ tender_portal;", api)
    assert "limit_req zone=api_general burst=20 nodelay;" in api
    assert "limit_req_status 429;" in api
    for line in ("proxy_pass http://backend;", "proxy_http_version 1.1;",
                 'proxy_set_header Connection "";', "proxy_set_header Host $host;",
                 "proxy_set_header X-Real-IP $remote_addr;",
                 "proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;",
                 "proxy_set_header X-Forwarded-Proto $scheme;",
                 "proxy_set_header X-Request-ID $request_id;",
                 "proxy_set_header X-HTQ-Company $company;",
                 "proxy_read_timeout 45s;", "proxy_connect_timeout 5s;"):
        assert line in api, line
    assert "add_header" not in api
    assert "proxy_next_upstream" not in api

    page = _block(conf, "location ^~ /tasks/automation/shared/ ")
    assert "try_files /index.html =404;" in page
    assert re.search(r"access_log \S+ tender_portal;", page)
    for header in (
        'add_header X-Gateway "htqweb" always;',
        "add_header X-Request-ID $request_id always;",
        'add_header X-Content-Type-Options "nosniff" always;',
        'add_header X-Frame-Options "DENY" always;',
        'add_header Referrer-Policy "no-referrer" always;',
        'add_header X-Robots-Tag "noindex, nofollow" always;',
        'add_header Cache-Control "no-store" always;',
    ):
        assert header in page, header
    assert "SAMEORIGIN" not in page


def test_template_path_only_in_map_and_locations():
    conf = _conf()
    mapping = _block(conf, "map $request_uri $tender_portal_uri")
    directives = [line for line in conf.splitlines()
                  if "automation-templates/shared" in line and not line.lstrip().startswith("#")]
    in_map = [line for line in directives if line in mapping]
    headers = [line for line in directives if line.lstrip().startswith("location ^~ ")]
    assert len(in_map) == 1
    assert headers == ["    location ^~ /api/tasks/v1/automation-templates/shared/ {"]
    assert len(directives) == len(in_map) + len(headers)
    comment = conf[:conf.index("map $request_uri $tender_portal_uri")]
    comment = comment[comment.rindex("\n\n"):]
    assert "automation-templates/shared" in comment
    assert "/tasks/automation/shared" in comment
