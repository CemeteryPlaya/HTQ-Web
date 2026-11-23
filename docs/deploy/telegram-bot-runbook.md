# Telegram-бот уведомлений — включение и эксплуатация

Центр уведомлений (`apps.notifications`) шлёт в Telegram все события портала,
которые пользователь не отключил по разделам. Бот пользователей — **отдельный**
от бота алертов Grafana. По умолчанию канал выключен: пока токен, имя бота и
секрет вебхука не заданы, «Подключить Telegram» отвечает 503 `E-NTF-03`.

## 1. Переменные боевого `.env`

```
NOTIFY_TELEGRAM_BOT_TOKEN=<токен от @BotFather>
NOTIFY_TELEGRAM_BOT_NAME=<имя бота без @>
NOTIFY_TELEGRAM_WEBHOOK_SECRET=<длинная случайная строка, A-Z a-z 0-9 _ ->
PUBLIC_BASE_URL=https://<голый домен>      # обязательно https
```

Все три `NOTIFY_TELEGRAM_*` проброшены во все три compose-файла. Токен нигде не
печатается: ни команда, ни ошибки, ни логи его не показывают.

## 2. Перезапуск и регистрация вебхука

1. Перезапустить backend: `docker compose up -d --no-deps backend-web backend-asgi backend-worker`.
2. Зарегистрировать вебхук:
   `docker compose exec backend-web python manage.py notifications_telegram_webhook --set`
   — печатает «Вебхук установлен: <адрес>». Нет токена или секрета, либо
   `PUBLIC_BASE_URL` не на `https://` — команда останавливается с причиной.

## 3. Проверка

- `… notifications_telegram_webhook --info` — `url` совпадает с ожидаемым,
  `pending_update_count` близок к 0, `last_error_message` пуст.
- Проба привязки: в «Настройках уведомлений» нажать «Подключить Telegram», в
  боте — «Старт»; бот подтверждает привязку, канал включается сам. `/stop` в
  боте и отвязка на портале снимают привязку.
- Без верного заголовка `X-Telegram-Bot-Api-Secret-Token` вебхук отвечает 403.

## 4. Откат

`… notifications_telegram_webhook --delete` снимает вебхук (бот перестаёт
получать сообщения; доставка в уже привязанные чаты не затрагивается). Полностью
выключить канал — очистить `NOTIFY_TELEGRAM_BOT_TOKEN` и перезапустить backend.
Смена секрета — новое значение в `.env`, перезапуск и повторный `--set`.
