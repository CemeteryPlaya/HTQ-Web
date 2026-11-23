"""notifications_telegram_webhook: регистрация вебхука бота, токен в выводе не появляется."""

import pytest
from django.core.management import CommandError, call_command

from apps.notifications.services import telegram_api

TOKEN = "123456:SECRET-TOKEN"


@pytest.fixture
def conf(settings):
    settings.NOTIFY_TELEGRAM_BOT_TOKEN = TOKEN
    settings.NOTIFY_TELEGRAM_WEBHOOK_SECRET = "whsec"
    settings.PUBLIC_BASE_URL = "https://htq.group"


def test_set_calls_set_webhook(conf, monkeypatch, capsys):
    calls = []
    monkeypatch.setattr(telegram_api, "call", lambda m, p: calls.append((m, p)) or True)
    call_command("notifications_telegram_webhook", "--set")
    url = "https://htq.group/api/notifications/v1/telegram/webhook"
    assert calls == [("setWebhook", {"url": url, "secret_token": "whsec",
                                     "allowed_updates": ["message"]})]
    out = capsys.readouterr().out
    assert f"Вебхук установлен: {url}" in out and TOKEN not in out


def test_set_requires_https(conf, settings):
    settings.PUBLIC_BASE_URL = "http://x"
    with pytest.raises(CommandError):
        call_command("notifications_telegram_webhook", "--set")


def test_requires_token_and_secret(conf, settings):
    settings.NOTIFY_TELEGRAM_WEBHOOK_SECRET = ""
    with pytest.raises(CommandError):
        call_command("notifications_telegram_webhook", "--set")
    settings.NOTIFY_TELEGRAM_BOT_TOKEN = ""
    with pytest.raises(CommandError):
        call_command("notifications_telegram_webhook", "--info")


def test_info_and_delete(conf, monkeypatch, capsys):
    calls = []

    def fake(method, payload):
        calls.append(method)
        return {"url": "u", "pending_update_count": 2, "last_error_message": "boom"}

    monkeypatch.setattr(telegram_api, "call", fake)
    call_command("notifications_telegram_webhook", "--info")
    call_command("notifications_telegram_webhook", "--delete")
    out = capsys.readouterr().out
    assert calls == ["getWebhookInfo", "deleteWebhook"]
    assert "pending_update_count: 2" in out and "boom" in out and TOKEN not in out


def test_telegram_error_is_command_error(conf, monkeypatch):
    def boom(m, p):
        raise telegram_api.TelegramError("Telegram ответил 401: ***")

    monkeypatch.setattr(telegram_api, "call", boom)
    with pytest.raises(CommandError, match="401"):
        call_command("notifications_telegram_webhook", "--info")


def test_argument_required(conf):
    with pytest.raises(CommandError):
        call_command("notifications_telegram_webhook")
