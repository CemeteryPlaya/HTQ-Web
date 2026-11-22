"""Связность тендерного модуля для экранов (ревью 22.11, H-22, M-20, M-21):

- журнал изменений тендера и заявки читается ручкой ``…/history`` — по
  правилам видимости самого документа, с именами авторов записей;
- «Обзор» раздела (``GET overview``): блок — только при праве просмотра его
  узла, число у каждой ссылки совпадает с ``total`` реестра по ней (в том
  числе очереди тендеров ``?queue=``);
- портал заранее знает, принимаются ли файлы КП (``uploads_available``):
  без антивируса загрузка отвечает 503, и форма не должна обещать её.
"""

from __future__ import annotations

import uuid
from datetime import timedelta
from types import SimpleNamespace

import pytest
from django.core.cache import cache
from django.test import Client
from django.utils import timezone

from apps.tender.models import Invitation, Tender
from apps.tender.tests import helpers as h
from apps.tender.tests import test_portal_access as portal
from htqweb.tenancy.db import use_company

pytestmark = pytest.mark.django_db


@pytest.fixture
def world(company_context):
    slug = company_context["slug"]
    h.staff(slug)
    req = h.approved_request(slug)
    return SimpleNamespace(slug=slug, req=req)


def _tender(world, user_id=h.SN, req=None) -> dict:
    resp = h.call("post", "tenders", world.slug, user_id, h.tender_body(req or world.req))
    assert resp.status_code == 201, resp.content
    return resp.json()


def _set(world, tender_id: str, **fields) -> None:
    with use_company(world.slug):
        Tender.objects.filter(pk=tender_id).update(**fields)


def _total(world, user_id: int, path: str) -> int:
    resp = h.call("get", path, world.slug, user_id)
    assert resp.status_code == 200, resp.content
    return resp.json()["total"]


# ── журнал изменений ───────────────────────────────────────────────────────

def test_tender_history_follows_card_visibility(world):
    card = _tender(world)

    mine = h.call("get", f"tenders/{card['id']}/history", world.slug, h.SN)
    assert mine.status_code == 200, mine.content
    rows = mine.json()
    assert [r["action"] for r in rows] == ["created"]
    assert rows[0]["actor_id"] == h.SN
    assert f"Тестов{h.SN}" in rows[0]["actor_name"]
    assert set(rows[0]) == {"id", "action", "actor_id", "actor_name", "changes", "comment",
                            "created_at"}

    # Держатель «всех тендеров» видит, чужой закупщик — как несуществующий.
    assert h.call("get", f"tenders/{card['id']}/history", world.slug, h.FD).status_code == 200
    assert h.call("get", f"tenders/{card['id']}/history", world.slug, h.SN2).status_code == 404
    assert h.call("get", "tenders/not-a-uuid/history", world.slug, h.SN).status_code == 404


def test_request_history_follows_card_visibility(world):
    resp = h.call("get", f"requests/{world.req.id}/history", world.slug, h.SN)
    assert resp.status_code == 200, resp.content
    assert [r["action"] for r in resp.json()] == ["created"]
    assert h.call("get", f"requests/{world.req.id}/history", world.slug,
                  h.SN2).status_code == 404


# ── очереди реестра тендеров ───────────────────────────────────────────────

def test_registry_queues(world):
    past = _tender(world)
    _set(world, past["id"], status="intake", deadline_at=timezone.now() - timedelta(hours=1))
    running = _tender(world, req=h.approved_request(world.slug))
    _set(world, running["id"], status="intake", deadline_at=timezone.now() + timedelta(days=3))
    answered = _tender(world, req=h.approved_request(world.slug))
    _set(world, answered["id"], status="intake", deadline_at=timezone.now() + timedelta(days=3))
    with use_company(world.slug):
        for tender_id, mail, status in ((answered["id"], "a@a.kz", "submitted"),
                                        (answered["id"], "b@b.kz", "declined"),
                                        (running["id"], "c@c.kz", "opened")):
            Invitation.objects.create(tender_id=tender_id, email=mail, name=mail,
                                      counterparty_id=uuid.uuid4(), status=status)
    award = _tender(world, req=h.approved_request(world.slug))
    _set(world, award["id"], status="rework")
    delivery = _tender(world, req=h.approved_request(world.slug))
    _set(world, delivery["id"], status="delivery")

    def ids(queue):
        rows = h.call("get", f"tenders?queue={queue}", world.slug, h.SN).json()["results"]
        return {r["id"] for r in rows}

    assert ids("to_open") == {past["id"], answered["id"]}
    assert ids("award") == {award["id"]}
    assert ids("delivery") == {delivery["id"]}
    bad = h.call("get", "tenders?queue=nonsense", world.slug, h.SN)
    assert bad.status_code == 422


# ── обзор ──────────────────────────────────────────────────────────────────

def test_overview_numbers_equal_registry_totals(world):
    draft = h.call("post", "requests", world.slug, h.SN, h.body(_project(world)))
    assert draft.status_code == 201, draft.content
    intake = _tender(world)
    _set(world, intake["id"], status="intake", deadline_at=timezone.now() - timedelta(hours=1))
    approval = _tender(world, req=h.approved_request(world.slug))
    _set(world, approval["id"], status="on_approval")
    # Чужой тендер закупщику не считается.
    _tender(world, user_id=h.SN2, req=h.approved_request(world.slug, author=h.SN2))

    data = h.call("get", "overview", world.slug, h.SN).json()
    req_block, tnd_block = data["requests"], data["tenders"]
    assert req_block["can_create"] is True and tnd_block["can_create"] is True
    for status, count in req_block["by_status"].items():
        assert count == _total(world, h.SN, f"requests?status={status}"), status
    assert req_block["total"] == _total(world, h.SN, "requests")
    assert req_block["by_status"]["draft"] == 1
    for status, count in tnd_block["by_status"].items():
        assert count == _total(world, h.SN, f"tenders?status={status}"), status
    for queue, count in tnd_block["queues"].items():
        assert count == _total(world, h.SN, f"tenders?queue={queue}"), queue
    assert tnd_block["total"] == _total(world, h.SN, "tenders") == 2
    assert tnd_block["queues"]["to_open"] == 1
    assert tnd_block["by_status"]["on_approval"] == 1
    assert data["approvals"] == {"pending": 0}

    # ФД — все тендеры; создавать не может.
    fd = h.call("get", "overview", world.slug, h.FD).json()
    assert fd["tenders"]["total"] == 3 and fd["tenders"]["can_create"] is False


def test_overview_hides_blocks_without_node(world):
    # Проверяющий качества (tender-quality) заявок не видит — блока нет.
    data = h.call("get", "overview", world.slug, h.TD).json()
    assert "requests" not in data
    assert "tenders" in data


def _project(world):
    with use_company(world.slug):
        return h.project("П-777")


# ── портал: загрузка КП доступна? ──────────────────────────────────────────

@pytest.fixture
def bound(company_context, settings):
    settings.PUBLIC_BASE_URL = "https://htq.group"          # Origin компании портала
    cache.clear()
    w = portal.build(company_context["slug"])
    client = Client()
    assert portal.post(client, w.slug, f"{w.token}/bind").status_code == 200
    return SimpleNamespace(**vars(w), client=client)


def test_portal_says_whether_uploads_are_accepted(bound, settings):
    settings.ANTIVIRUS_CLAMD_HOST = ""
    off = portal.get(bound.client, bound.slug, f"{bound.token}/tender")
    assert off.status_code == 200, off.content
    assert off.json()["uploads_available"] is False

    settings.ANTIVIRUS_CLAMD_HOST = "clamav"
    on = portal.get(bound.client, bound.slug, f"{bound.token}/tender")
    assert on.json()["uploads_available"] is True
