"""Сообщение в Telegram: вид, проверка получателя при отправке, ошибки Bot API."""

import httpx
import pytest

from apps.companies import interface as companies
from apps.companies.models import Company, CompanyKind
from apps.notifications.models import (ChannelPrefs, Delivery, Notification,
                                       TelegramLink)
from apps.notifications.services import delivery, telegram_api, telegram_format
from apps.users.models import User

TOKEN = "123456:SECRET-bot-token"


@pytest.fixture
def calls(monkeypatch):
    sent = []

    def fake(url, **kwargs):
        sent.append(kwargs["json"])
        return httpx.Response(200, request=httpx.Request("POST", url),
                              json={"ok": True, "result": {}})

    monkeypatch.setattr(telegram_api.httpx, "post", fake)
    return sent


def _respond(monkeypatch, status, body):
    def fake(url, **kwargs):
        return httpx.Response(status, request=httpx.Request("POST", url), json=body)

    monkeypatch.setattr(telegram_api.httpx, "post", fake)


@pytest.fixture
def setup(db, settings):
    settings.NOTIFY_TELEGRAM_BOT_TOKEN = TOKEN
    settings.PUBLIC_BASE_URL = "https://htq.group"
    settings.FALLBACK_MODE = "log"
    user = User.objects.create(username="ivanov", email="i@htq.test", password="x",
                               status="active")
    Company.objects.create(slug="htq-kz", name="Hi-Tech Qazaqstan",
                           kind=CompanyKind.CONSTRUCTION, subdomain="htq")
    companies.grant_membership("htq-kz", user.pk)
    TelegramLink.objects.create(user_id=user.pk, chat_id="555")
    ChannelPrefs.objects.create(user_id=user.pk, telegram=True)
    return user


def _delivery(user, **kw):
    fields = dict(recipient_id=user.pk, event="tasks.task", title="Новая задача",
                  url="/tasks/5", company_slug="htq-kz")
    fields.update(kw)
    note = Notification.objects.create(**fields)
    return Delivery.objects.create(notification=note, channel="telegram")


def test_message_has_header_title_text_and_button(setup, calls):
    item = _delivery(setup, text="Подробности")
    delivery.deliver(item.id)
    payload = calls[0]
    assert payload["text"].startswith("📋 Задачи и доски · Hi-Tech Qazaqstan\n<b>")
    assert payload["parse_mode"] == "HTML"
    button = payload["reply_markup"]["inline_keyboard"][0][0]
    assert button["text"] == "Открыть"
    assert button["url"] == "https://htq.htq.group/tasks/5"
    assert Delivery.objects.get(pk=item.id).state == "sent"


def test_html_is_escaped():
    text, _ = telegram_format.render(group_key="other", company_name=None,
                                     title="ООО «<Альфа> & Ко»", text="", url="")
    assert "&lt;Альфа&gt; &amp; Ко" in text


def test_long_text_is_cut_to_limit():
    text, _ = telegram_format.render(group_key="tasks", company_name="К", title="Заголовок",
                                     text="я" * 10_000, url="https://x.test/a")
    assert len(text) <= 4096 and text.endswith("…")
    assert "<b>Заголовок</b>" in text


def test_non_https_link_goes_to_text(setup, calls, settings):
    settings.PUBLIC_BASE_URL = "http://group.localhost:3000"
    Company.objects.filter(slug="htq-kz").update(subdomain="")
    from django.core.cache import cache
    cache.clear()
    delivery.deliver(_delivery(setup).id)
    payload = calls[0]
    assert "reply_markup" not in payload
    assert payload["text"].splitlines()[-1].endswith("/tasks/5")


def test_inactive_user_is_skipped(setup, calls):
    User.objects.filter(pk=setup.pk).update(status="suspended")
    item = _delivery(setup)
    delivery.deliver(item.id)
    assert Delivery.objects.get(pk=item.id).state == "skipped" and calls == []


def test_revoked_member_is_skipped(setup, calls):
    from apps.companies.models import CompanyMembership
    CompanyMembership.objects.filter(user_id=setup.pk).delete()
    from django.core.cache import cache
    cache.clear()
    item = _delivery(setup)
    delivery.deliver(item.id)
    assert Delivery.objects.get(pk=item.id).state == "skipped" and calls == []


def test_member_without_login_still_receives(setup, calls):
    from apps.companies.models import CompanyMembership
    CompanyMembership.objects.filter(user_id=setup.pk).update(login_allowed=False)
    from django.core.cache import cache
    cache.clear()
    item = _delivery(setup)
    delivery.deliver(item.id)
    assert Delivery.objects.get(pk=item.id).state == "sent"


def test_blocked_bot_unlinks_without_retry(setup, monkeypatch):
    _respond(monkeypatch, 403, {"ok": False, "description": "Forbidden: bot was blocked"})
    item = _delivery(setup)
    delivery.deliver(item.id)
    item.refresh_from_db()
    assert (item.state, item.attempts) == ("failed", 1)
    assert TelegramLink.objects.get(user_id=setup.pk).chat_id == ""
    assert ChannelPrefs.objects.get(user_id=setup.pk).telegram is False


def test_rate_limit_retries_after_given_pause(setup, monkeypatch):
    _respond(monkeypatch, 429, {"ok": False, "parameters": {"retry_after": 7}})
    item = _delivery(setup)
    with pytest.raises(delivery.RetryLater) as exc:
        delivery.deliver(item.id)
    # Пауза Telegram плюс разброс до 30 с — чтобы повторы не пришли пачкой.
    assert 7 <= exc.value.countdown <= 7 + delivery.RATE_LIMIT_JITTER


def test_rate_limit_pause_is_clamped(setup, monkeypatch):
    _respond(monkeypatch, 429, {"ok": False, "parameters": {"retry_after": 5000}})
    item = _delivery(setup)
    with pytest.raises(delivery.RetryLater) as exc:
        delivery.deliver(item.id)
    assert (delivery.RATE_LIMIT_MAX_PAUSE <= exc.value.countdown
            <= delivery.RATE_LIMIT_MAX_PAUSE + delivery.RATE_LIMIT_JITTER)


def test_rate_limit_does_not_use_up_attempts(setup, monkeypatch):
    """429 — не сбой доставки: при лимите на последней попытке она не теряется."""
    _respond(monkeypatch, 429, {"ok": False, "parameters": {"retry_after": 3}})
    item = _delivery(setup)
    Delivery.objects.filter(pk=item.pk).update(attempts=delivery.MAX_ATTEMPTS - 1)
    with pytest.raises(delivery.RetryLater):
        delivery.deliver(item.id)
    item.refresh_from_db()
    assert (item.state, item.attempts, item.rate_limited) == (
        "pending", delivery.MAX_ATTEMPTS - 1, 1)


def test_rate_limit_has_its_own_cap(setup, monkeypatch):
    _respond(monkeypatch, 429, {"ok": False, "parameters": {"retry_after": 3}})
    item = _delivery(setup)
    Delivery.objects.filter(pk=item.pk).update(rate_limited=delivery.RATE_LIMIT_MAX - 1)
    delivery.deliver(item.id)  # без RetryLater: лимит повторов исчерпан
    item.refresh_from_db()
    assert (item.state, item.attempts, item.rate_limited) == (
        "failed", 0, delivery.RATE_LIMIT_MAX)


def test_task_passes_the_countdown_to_celery(monkeypatch):
    from apps.notifications import tasks

    monkeypatch.setattr(tasks, "require_service", lambda name: None)

    def rate_limited(delivery_id):
        raise delivery.RetryLater("429", countdown=42)

    seen = {}

    def retry(**kwargs):
        seen.update(kwargs)
        return RuntimeError("retry")

    monkeypatch.setattr(delivery, "deliver", rate_limited)
    monkeypatch.setattr(tasks.deliver, "retry", retry)
    with pytest.raises(RuntimeError):
        tasks.deliver.run(1)
    assert seen["countdown"] == 42


def test_celery_does_not_cap_retries_before_the_service():
    """Счёт попыток ведёт ``Delivery`` (``MAX_ATTEMPTS`` и отдельный лимит 429):
    свой предел Celery оборвал бы цепочку повторов раньше, оставив строку pending."""
    from apps.notifications import tasks

    assert tasks.deliver.max_retries is None


def test_blocked_bot_keeps_a_newer_link(setup, monkeypatch):
    """Пока шла отправка в старый чат, человек привязал новый: 403 старого
    чата новую привязку не снимает."""
    def fake(url, **kwargs):
        TelegramLink.objects.filter(user_id=setup.pk).update(chat_id="777")
        return httpx.Response(403, request=httpx.Request("POST", url),
                              json={"ok": False, "description": "Forbidden: bot was blocked"})

    monkeypatch.setattr(telegram_api.httpx, "post", fake)
    item = _delivery(setup)
    delivery.deliver(item.id)
    assert Delivery.objects.get(pk=item.id).state == "failed"
    assert TelegramLink.objects.get(user_id=setup.pk).chat_id == "777"
    assert ChannelPrefs.objects.get(user_id=setup.pk).telegram is True


def test_chat_not_found_is_treated_as_blocked(setup, monkeypatch):
    _respond(monkeypatch, 400, {"ok": False, "description": "Bad Request: chat not found"})
    item = _delivery(setup)
    delivery.deliver(item.id)
    item.refresh_from_db()
    assert (item.state, item.attempts) == ("failed", 1)
    assert TelegramLink.objects.get(user_id=setup.pk).chat_id == ""
    assert ChannelPrefs.objects.get(user_id=setup.pk).telegram is False


def test_telegram_switched_off_meanwhile_is_skipped(setup, calls):
    """Настройки могли измениться, пока доставка стояла в очереди."""
    item = _delivery(setup)
    ChannelPrefs.objects.filter(user_id=setup.pk).update(telegram=False)
    delivery.deliver(item.id)
    assert Delivery.objects.get(pk=item.id).state == "skipped"
    assert calls == []


def test_group_muted_meanwhile_is_skipped(setup, calls):
    item = _delivery(setup)  # событие tasks.task — раздел «tasks»
    ChannelPrefs.objects.filter(user_id=setup.pk).update(telegram_muted=["tasks"])
    delivery.deliver(item.id)
    assert Delivery.objects.get(pk=item.id).state == "skipped"
    assert calls == []


def test_token_never_in_error(setup, monkeypatch):
    _respond(monkeypatch, 500, {"ok": False, "description": f"oops {TOKEN}"})
    item = _delivery(setup)
    with pytest.raises(delivery.RetryLater) as exc:
        delivery.deliver(item.id)
    item.refresh_from_db()
    assert "***" in item.last_error and TOKEN not in item.last_error
    assert TOKEN not in str(exc.value)


def test_httpx_does_not_log_request_urls():
    import logging
    # В адресе запроса к Bot API — токен бота.
    assert logging.getLogger("httpx").getEffectiveLevel() >= logging.WARNING
    assert logging.getLogger("httpcore").getEffectiveLevel() >= logging.WARNING


def test_telegram_link_for_unenterable_company_is_bare_domain(setup, calls):
    from apps.companies.models import CompanyMembership
    from django.core.cache import cache
    CompanyMembership.objects.filter(user_id=setup.pk).update(login_allowed=False)
    cache.clear()
    delivery.deliver(_delivery(setup).id)
    payload = calls[0]
    assert payload["reply_markup"]["inline_keyboard"][0][0]["url"] == "https://htq.group/tasks/5"
    assert "Hi-Tech Qazaqstan" not in payload["text"]
    assert payload["text"].startswith("📋 Задачи и доски\n<b>")
