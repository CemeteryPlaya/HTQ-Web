"""Шлюз и алерт для ссылок на файлы отдела (волна 2, R2.3б, спека §2.3
п.14–17а, п.19, AC-29, AC-34).

Читает ``infra/nginx/default.conf`` и ``rules.yml`` текстом: живого nginx и
Grafana в pytest нет. Без файлов (образ backend без каталога ``infra``) —
``skip``, как ``apps/notifications/tests/test_links_mirror.py``.
"""
from __future__ import annotations

import re
from pathlib import Path

import pytest
from django.conf import settings

ROOT = Path(settings.BASE_DIR).parent
NGINX = ROOT / "infra" / "nginx" / "default.conf"
RULES = ROOT / "infra" / "logging" / "grafana-provisioning" / "alerting" / "rules.yml"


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


@pytest.mark.skipif(not NGINX.exists(), reason="нет infra/nginx/default.conf")
def test_nginx_shared_file_locations():
    conf = NGINX.read_text(encoding="utf-8")

    page = _block(conf, "location ^~ /s/f/ ")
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
    assert "strict-origin-when-cross-origin" not in page

    for header, zone in (("location ^~ /api/hr/v1/public/files/ ", "api_public"),
                         ("location ^~ /api/hr/v1/shared-files/ ", "api_general")):
        block = _block(conf, header)
        assert f"limit_req zone={zone} " in block, header
        assert "limit_req_status 429;" in block, header
        assert re.search(r"access_log \S+ tender_portal;", block), header
        assert "proxy_set_header X-Real-IP $remote_addr;" in block, header
        assert "proxy_set_header X-HTQ-Company $company;" in block, header
        assert "add_header" not in block, header
    assert "burst=5 nodelay" in _block(conf, "location ^~ /api/hr/v1/public/files/ ")
    assert "burst=20 nodelay" in _block(conf, "location ^~ /api/hr/v1/shared-files/ ")

    mapping = _block(conf, "map $request_uri $tender_portal_uri")
    for pattern in ('"~^/s/f/[^/?]+', '"~^/api/hr/v1/shared-files/[^/?]+',
                    '"~^/api/hr/v1/public/files/[^/?]+'):
        assert pattern in mapping, pattern
    for masked in ("/s/f/***", "/api/hr/v1/shared-files/***", "/api/hr/v1/public/files/***"):
        assert masked in mapping, masked


@pytest.mark.skipif(not RULES.exists(), reason="нет rules.yml")
def test_share_link_probing_rule_mentions_files():
    text = RULES.read_text(encoding="utf-8")
    start = text.index("- uid: htqweb-share-link-probing")
    following = text.find("\n      - uid:", start + 1)
    block = text[start : following if following != -1 else len(text)]

    title = re.search(r'title: "([^"]+)"', block).group(1)
    summary = re.search(r'summary: "([^"]+)"', block).group(1)
    description = block[block.index("description: |"):]
    assert "файлы отдела" in title
    assert "файлов отдела" in summary
    assert "/s/f/" in description
    assert '|= "share_link_denied"' in block
    assert "params: [20]" in block
    assert "for: 5m" in block
