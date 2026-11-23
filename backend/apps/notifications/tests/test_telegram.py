"""Привязка Telegram: код из профиля → /start <код> в боте → chat_id сохранён."""

import json

import pytest
from django.test import Client

from apps.access.tests.helpers import token
from apps.notifications.models import ChannelPrefs, TelegramLink

BASE = "/api/notifications/v1"


@pytest.mark.django_db
def test_link_flow(settings):
    settings.NOTIFY_TELEGRAM_BOT_TOKEN = "123:bot"
    settings.NOTIFY_TELEGRAM_BOT_NAME = "htq_notify_bot"
    settings.NOTIFY_TELEGRAM_WEBHOOK_SECRET = "s3cret"
    auth = {"HTTP_AUTHORIZATION": f"Bearer {token(user_id=7, sub='7')}"}
    started = Client().post(f"{BASE}/telegram/link", **auth).json()
    assert started["url"].startswith("https://t.me/htq_notify_bot?start=")
    code = started["url"].rsplit("=", 1)[1]

    update = {"message": {"chat": {"id": 555, "type": "private"}, "text": f"/start {code}"}}
    wrong = Client().post(f"{BASE}/telegram/webhook", data=json.dumps(update),
                          content_type="application/json",
                          HTTP_X_TELEGRAM_BOT_API_SECRET_TOKEN="nope")
    assert wrong.status_code == 403
    ok = Client().post(f"{BASE}/telegram/webhook", data=json.dumps(update),
                       content_type="application/json",
                       HTTP_X_TELEGRAM_BOT_API_SECRET_TOKEN="s3cret")
    assert ok.status_code == 200
    assert TelegramLink.objects.get(user_id=7).chat_id == "555"
    body = ok.json()
    assert body["method"] == "sendMessage" and body["chat_id"] == 555
    assert body["text"].startswith("Telegram подключён")
    assert ChannelPrefs.objects.get(user_id=7).telegram is True


@pytest.mark.django_db
def test_expired_or_unknown_code_does_not_link(settings):
    settings.NOTIFY_TELEGRAM_WEBHOOK_SECRET = "s3cret"
    update = {"message": {"chat": {"id": 555, "type": "private"}, "text": "/start nosuchcode"}}
    response = Client().post(f"{BASE}/telegram/webhook", data=json.dumps(update),
                             content_type="application/json",
                             HTTP_X_TELEGRAM_BOT_API_SECRET_TOKEN="s3cret")
    assert response.json()["text"].startswith("Ссылка устарела")
    assert not TelegramLink.objects.exclude(chat_id="").exists()


@pytest.mark.django_db
def test_expired_code_does_not_link(settings):
    from datetime import timedelta

    from django.utils import timezone

    _bot(settings)
    code = _code(7)
    TelegramLink.objects.filter(user_id=7).update(
        code_expires_at=timezone.now() - timedelta(seconds=1))
    assert _say(f"/start {code}").json()["text"].startswith("Ссылка устарела")
    assert TelegramLink.objects.get(user_id=7).chat_id == ""


@pytest.mark.django_db
def test_webhook_with_broken_json_is_400(settings):
    settings.NOTIFY_TELEGRAM_WEBHOOK_SECRET = "s3cret"
    response = Client().post(f"{BASE}/telegram/webhook", data="{not json",
                             content_type="application/json",
                             HTTP_X_TELEGRAM_BOT_API_SECRET_TOKEN="s3cret")
    assert response.status_code == 400


@pytest.mark.django_db
@pytest.mark.parametrize("missing", ["NOTIFY_TELEGRAM_BOT_TOKEN", "NOTIFY_TELEGRAM_BOT_NAME",
                                     "NOTIFY_TELEGRAM_WEBHOOK_SECRET"])
def test_link_without_bot_is_503(settings, missing):
    """Без токена, имени бота или секрета вебхука привязка не сработает — вместо
    нерабочей ссылки ``t.me/?start=`` честный ответ «бот не настроен»."""
    settings.NOTIFY_TELEGRAM_BOT_TOKEN = "123:bot"
    settings.NOTIFY_TELEGRAM_BOT_NAME = "htq_notify_bot"
    settings.NOTIFY_TELEGRAM_WEBHOOK_SECRET = "s3cret"
    setattr(settings, missing, "")
    auth = {"HTTP_AUTHORIZATION": f"Bearer {token(user_id=7, sub='7')}"}
    response = Client().post(f"{BASE}/telegram/link", **auth)
    assert response.status_code == 503 and response.json()["code"] == "E-NTF-03"
    assert not TelegramLink.objects.exists()


def _bot(settings):
    settings.NOTIFY_TELEGRAM_BOT_TOKEN = "123:bot"
    settings.NOTIFY_TELEGRAM_BOT_NAME = "htq_notify_bot"
    settings.NOTIFY_TELEGRAM_WEBHOOK_SECRET = "s3cret"


def _auth(uid):
    return {"HTTP_AUTHORIZATION": f"Bearer {token(user_id=uid, sub=str(uid))}"}


def _code(uid):
    url = Client().post(f"{BASE}/telegram/link", **_auth(uid)).json()["url"]
    return url.rsplit("=", 1)[1]


def _say(text, chat_type="private", chat_id=555):
    update = {"message": {"chat": {"id": chat_id, "type": chat_type}, "text": text}}
    return Client().post(f"{BASE}/telegram/webhook", data=json.dumps(update),
                         content_type="application/json",
                         HTTP_X_TELEGRAM_BOT_API_SECRET_TOKEN="s3cret")


@pytest.mark.django_db
def test_group_chat_cannot_link(settings):
    _bot(settings)
    code = _code(7)
    body = _say(f"/start {code}", chat_type="group").json()
    assert body["text"].startswith("Подключите бота в личном чате")
    assert not TelegramLink.objects.exclude(chat_id="").exists()
    assert _say(f"/start {code}").json()["text"].startswith("Telegram подключён")
    assert TelegramLink.objects.get(user_id=7).chat_id == "555"


@pytest.mark.django_db
def test_used_code_is_stale(settings):
    _bot(settings)
    code = _code(7)
    _say(f"/start {code}")
    assert _say(f"/start {code}").json()["text"].startswith("Ссылка устарела")


@pytest.mark.django_db
def test_same_chat_moves_to_second_user(settings):
    _bot(settings)
    _say(f"/start {_code(7)}")
    _say(f"/start {_code(8)}")
    first = TelegramLink.objects.get(user_id=7)
    assert first.chat_id == "" and ChannelPrefs.objects.get(user_id=7).telegram is False
    assert TelegramLink.objects.get(user_id=8).chat_id == "555"
    assert ChannelPrefs.objects.get(user_id=8).telegram is True


@pytest.mark.django_db
def test_stop_unlinks(settings):
    _bot(settings)
    _say(f"/start {_code(7)}")
    body = _say("/stop").json()
    assert body["text"].startswith("Уведомления отключены")
    assert TelegramLink.objects.get(user_id=7).chat_id == ""
    assert ChannelPrefs.objects.get(user_id=7).telegram is False
    assert _say("/stop").json()["text"].startswith("Уведомления отключены")


@pytest.mark.django_db
def test_plain_text_gets_help(settings):
    _bot(settings)
    for text in ("/start", "привет"):
        assert _say(text).json()["text"].startswith("Это бот уведомлений портала HTQ")


@pytest.mark.django_db
@pytest.mark.parametrize("chat", ["555", [555], {"id": None}, {"id": [1]}, {"id": {"x": 1}},
                                  {"id": True}, {"id": "9" * 100}, {"id": 10 ** 40}])
def test_malformed_chat_is_ignored(settings, chat):
    """Чужое тело с кривым ``chat`` — 200 и молчание, а не 500."""
    _bot(settings)
    update = {"message": {"chat": chat, "text": "/stop"}}
    response = Client().post(f"{BASE}/telegram/webhook", data=json.dumps(update),
                             content_type="application/json",
                             HTTP_X_TELEGRAM_BOT_API_SECRET_TOKEN="s3cret")
    assert response.status_code == 200 and response.json() == {"ok": True}


@pytest.mark.django_db
def test_update_without_message_is_ok(settings):
    _bot(settings)
    response = Client().post(f"{BASE}/telegram/webhook",
                             data=json.dumps({"edited_message": {"text": "x"}}),
                             content_type="application/json",
                             HTTP_X_TELEGRAM_BOT_API_SECRET_TOKEN="s3cret")
    assert response.status_code == 200 and response.json() == {"ok": True}


@pytest.mark.django_db
@pytest.mark.parametrize("fails", [False, True])
def test_delete_link_from_portal(settings, monkeypatch, fails):
    from apps.notifications.services import telegram_api
    _bot(settings)
    sent = []

    def fake(chat_id, text, **kw):
        sent.append((chat_id, text))
        if fails:
            raise telegram_api.TelegramError("down")

    monkeypatch.setattr(telegram_api, "send_message", fake)
    _say(f"/start {_code(7)}")
    response = Client().delete(f"{BASE}/telegram/link", **_auth(7))
    assert response.status_code == 200
    assert response.json()["telegram_linked"] is False
    assert sent and sent[0][0] == "555"
    assert sent[0][1].startswith("Telegram отключён на портале")
