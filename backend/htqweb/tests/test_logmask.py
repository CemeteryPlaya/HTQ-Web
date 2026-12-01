"""Маскировка секретов в путях логов (htqweb/logmask.py)."""

from __future__ import annotations

import logging

import pytest

from htqweb.logmask import MaskSecretPaths, mask

TOKEN = "k3J9-token_value_0123456789abcdef0123456789"


def test_portal_token_is_masked_in_api_and_page_paths():
    assert mask(f"Forbidden: /api/tender/v1/supplier/{TOKEN}/offer") == (
        "Forbidden: /api/tender/v1/supplier/***/offer")
    assert mask(f'"GET /supplier/{TOKEN} HTTP/1.1" 200') == '"GET /supplier/*** HTTP/1.1" 200'
    assert mask(f"/api/tender/v1/supplier/{TOKEN}?x=1") == "/api/tender/v1/supplier/***?x=1"


def test_other_paths_are_untouched():
    for text in ("Not Found: /api/tender/v1/tenders/12", "/api/bpp/v1/counterparties/5",
                 "supplier without slash"):
        assert mask(text) == text


def test_filter_rewrites_formatted_record_and_keeps_it():
    record = logging.LogRecord("django.request", logging.WARNING, __file__, 1, "%s: %s",
                               ("Forbidden", f"/api/tender/v1/supplier/{TOKEN}/tender"), None)
    assert MaskSecretPaths().filter(record) is True
    assert record.getMessage() == "Forbidden: /api/tender/v1/supplier/***/tender"
    assert TOKEN not in record.getMessage()


# ── ссылки на файлы отдела (волна 2, R2.3б, спека §2.3 п.18, AC-31) ──────────

FILE_TOKEN = "AbC-dEf_0123456789abcdefghijklmnopqrstuvwx"


@pytest.mark.parametrize(("raw", "masked"), [
    (f"/s/f/{FILE_TOKEN}", "/s/f/***"),
    (f"/s/f/{FILE_TOKEN}?x=1", "/s/f/***?x=1"),
    (f"Not Found: /api/hr/v1/shared-files/{FILE_TOKEN}", "Not Found: /api/hr/v1/shared-files/***"),
    (f"Not Found: /api/hr/v1/public/files/{FILE_TOKEN}", "Not Found: /api/hr/v1/public/files/***"),
    (f"/api/tender/v1/supplier/{FILE_TOKEN}/offer", "/api/tender/v1/supplier/***/offer"),
])
def test_mask_file_share_paths(raw, masked):
    assert mask(raw) == masked
    assert FILE_TOKEN not in mask(raw)


@pytest.mark.parametrize("text", [
    "/api/hr/v1/department-files/shared-with-me",
    "/api/hr/v1/department-files/12/shares",
    "/api/hr/v1/public/org/abc",
    "/docs/f/x",
])
def test_mask_leaves_neighbours(text):
    assert mask(text) == text


# ── ссылки на шаблоны автоматизации (волна 4, R4.3, спека §2.3 п.9, AC-30) ────

TEMPLATE_TOKEN = "AbC_123-tok0123456789abcdefghijklmnopqrstu"


def test_mask_automation_template_paths():
    assert mask(f"Not Found: /api/tasks/v1/automation-templates/shared/{TEMPLATE_TOKEN}/copy") == (
        "Not Found: /api/tasks/v1/automation-templates/shared/***/copy")
    assert mask(f"/tasks/automation/shared/{TEMPLATE_TOKEN}") == "/tasks/automation/shared/***"
    for text in ("/api/tasks/v1/automation-templates/5/share",
                 "/api/tasks/v1/boards/automation/7"):
        assert mask(text) == text


def test_django_request_record_masked_for_templates(caplog):
    caplog.set_level(logging.WARNING, logger="django.request")
    path = f"/api/tasks/v1/automation-templates/shared/{TEMPLATE_TOKEN}/copy"
    logging.getLogger("django.request").warning("Not Found: %s", path)
    messages = [r.getMessage() for r in caplog.records if r.name == "django.request"]
    assert messages == ["Not Found: /api/tasks/v1/automation-templates/shared/***/copy"]
    assert TEMPLATE_TOKEN not in caplog.text
