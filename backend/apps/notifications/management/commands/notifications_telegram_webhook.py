"""Регистрация вебхука бота уведомлений в Telegram (токен в вывод не попадает)."""

from __future__ import annotations

from django.conf import settings
from django.core.management.base import BaseCommand, CommandError

from apps.notifications.services import telegram_api

WEBHOOK_PATH = "/api/notifications/v1/telegram/webhook"


class Command(BaseCommand):
    help = "Установить, снять или показать вебхук бота уведомлений."

    def add_arguments(self, parser):
        group = parser.add_mutually_exclusive_group(required=True)
        group.add_argument("--set", action="store_true", help="setWebhook на адрес портала")
        group.add_argument("--delete", action="store_true", help="deleteWebhook")
        group.add_argument("--info", action="store_true", help="getWebhookInfo")

    def handle(self, *args, **options):
        if not settings.NOTIFY_TELEGRAM_BOT_TOKEN:
            raise CommandError("Не задан NOTIFY_TELEGRAM_BOT_TOKEN.")
        try:
            if options["set"]:
                self._set()
            elif options["delete"]:
                telegram_api.call("deleteWebhook", {})
                self.stdout.write("Вебхук снят.")
            else:
                info = telegram_api.call("getWebhookInfo", {}) or {}
                for key in ("url", "pending_update_count", "last_error_message"):
                    self.stdout.write(f"{key}: {info.get(key, '')}")
        except telegram_api.TelegramError as exc:
            raise CommandError(str(exc)) from None

    def _set(self):
        secret = settings.NOTIFY_TELEGRAM_WEBHOOK_SECRET
        if not secret:
            raise CommandError("Не задан NOTIFY_TELEGRAM_WEBHOOK_SECRET.")
        base = (settings.PUBLIC_BASE_URL or "").strip().rstrip("/")
        if not base.startswith("https://"):
            raise CommandError("PUBLIC_BASE_URL должен начинаться с https:// (Telegram "
                               "принимает вебхук только по HTTPS).")
        url = base + WEBHOOK_PATH
        telegram_api.call("setWebhook", {"url": url, "secret_token": secret,
                                         "allowed_updates": ["message"]})
        self.stdout.write(f"Вебхук установлен: {url}")
