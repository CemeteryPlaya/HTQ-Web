"""Ссылка уведомления: путь по типу цели считает сервер, адрес — под получателя."""

import pytest

from apps.companies import interface as companies
from apps.companies.models import Company, CompanyKind
from apps.notifications import interface
from apps.notifications.models import Notification
from apps.notifications.services import center, links

UID = 7


@pytest.fixture(autouse=True)
def _quiet(monkeypatch):
    monkeypatch.setattr(center, "_enqueue", lambda ids: None)
    monkeypatch.setattr(center, "_realtime", lambda rows: None)


def test_path_for_known_types():
    assert links.path_for("task", "5") == "/tasks/5"
    assert links.path_for("calendar_event", "9") == "/calendar?event=9"
    assert links.path_for("hr_identity_request", "3") == "/hr/identity-requests?request=3"
    assert links.path_for("email_message", "") == "/email"
    assert links.path_for("task", "") == ""
    assert links.path_for("unknown", "1") == ""


@pytest.mark.django_db
def test_notify_fills_missing_url():
    interface.notify(recipients=[UID], event="tasks.task", title="t", company_slug=None,
                     target_type="task", target_id="5", deliver=False)
    assert Notification.objects.get(recipient_id=UID).url == "/tasks/5"
    Notification.objects.all().delete()
    interface.notify(recipients=[UID], event="tasks.task", title="t", company_slug=None,
                     target_type="task", target_id="5", url="/tasks/board?card=5",
                     deliver=False)
    assert Notification.objects.get(recipient_id=UID).url == "/tasks/board?card=5"


@pytest.mark.django_db
def test_absolute_for_uses_company_subdomain(settings):
    settings.PUBLIC_BASE_URL = "https://htq.group"
    Company.objects.create(slug="htq-kz", name="HTQ KZ", kind=CompanyKind.CONSTRUCTION,
                           subdomain="htq")
    companies.grant_membership("htq-kz", UID)
    assert links.absolute_for(UID, "htq-kz", "/tasks/5") == "https://htq.htq.group/tasks/5"


@pytest.mark.django_db
def test_absolute_for_bpp_delegation(settings):
    settings.PUBLIC_BASE_URL = "https://htq.group"
    hq = Company.objects.create(slug="hq", name="HQ", kind=CompanyKind.CONSTRUCTION)
    Company.objects.create(slug="ltd", name="LTD", kind=CompanyKind.CONSTRUCTION,
                           bpp_data_company=hq)
    companies.grant_membership("ltd", UID)
    companies.grant_membership("hq", UID, login_allowed=False)
    assert links.absolute_for(UID, "hq", "/bpp/x") == "https://ltd.htq.group/bpp/x"


def test_absolute_without_company_is_bare_domain(settings):
    settings.PUBLIC_BASE_URL = "https://htq.group"
    assert links.absolute_for(UID, None, "/signoff") == "https://htq.group/signoff"


@pytest.mark.django_db
def test_email_link_points_to_company_subdomain(settings):
    from django.core import mail

    from apps.notifications.models import Delivery
    from apps.notifications.services import delivery
    from apps.users.models import User

    settings.PUBLIC_BASE_URL = "https://htq.group"
    Company.objects.create(slug="htq-kz", name="HTQ KZ", kind=CompanyKind.CONSTRUCTION,
                           subdomain="htq")
    user = User.objects.create(username="petrov", email="petrov@htq.test", password="x",
                               status="active")
    companies.grant_membership("htq-kz", user.pk)
    note = Notification.objects.create(recipient_id=user.pk, company_slug="htq-kz",
                                       event="e", title="Задача", url="/tasks/5")
    item = Delivery.objects.create(notification=note, channel="email")
    delivery.deliver(item.id)
    assert "https://htq.htq.group/tasks/5" in mail.outbox[0].body


@pytest.mark.django_db
def test_absolute_for_unenterable_company_falls_back_to_bare_domain(settings):
    settings.PUBLIC_BASE_URL = "https://htq.group"
    Company.objects.create(slug="htq-kz", name="HTQ KZ", kind=CompanyKind.CONSTRUCTION,
                           subdomain="htq")
    companies.grant_membership("htq-kz", UID, login_allowed=False)
    assert links.absolute_for(UID, "htq-kz", "/tasks/5") == "https://htq.group/tasks/5"
