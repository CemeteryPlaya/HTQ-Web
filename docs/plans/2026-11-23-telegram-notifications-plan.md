# Уведомления портала в Telegram — план реализации

> **Для исполнителей-агентов:** ОБЯЗАТЕЛЬНЫЙ навык — superpowers:subagent-driven-development (рекомендуется) или superpowers:executing-plans; задачи идут по порядку, шаги отмечаются `- [ ]`.

**Цель:** каждое уведомление колокольчика уходит в Telegram пользователю с привязанным чатом — по группам событий, которые он выбрал, с кнопкой «Открыть» на первоисточник в его компании.

**Архитектура:** всё внутри `apps.notifications`. `center.notify` разводит почту (по-прежнему `deliver=True`) и Telegram (всегда, если включён канал, привязан чат и группа не выключена). Ссылка вычисляется на сервере (`services/links.py`) и строится под получателя. Отправка, вид сообщения и разговор с ботом — отдельные модули `telegram_api.py`, `telegram_format.py`, `telegram.py`.

**Стек:** Django 5.2.7 / Python 3.14, httpx, Celery; React + TanStack Query, vitest.

**Спецификация:** [docs/plans/2026-11-23-telegram-notifications-spec.md](2026-11-23-telegram-notifications-spec.md) — исполнитель читает её вместе с планом.

## Глобальные ограничения

- Интерпретатор — корневой `.venv` (Python 3.14). Тесты: `cd backend && ../.venv/Scripts/python.exe -m pytest <путь> -q` при поднятом `docker compose -f docker-compose.test-local.yml up -d db`. Один прогон pytest за раз.
- Соседние аппки — только через `apps.<x>.interface` (сторож `apps/core/tests/test_app_isolation.py`).
- Токен бота не попадает ни в текст сообщения, ни в `last_error`, ни в лог, ни в вывод команды (заменять на `***`, исключения httpx — только тип).
- Отправка в Telegram — только из Celery после коммита (outbox `Delivery`).
- Ветку не создавать: работа идёт в `sanzhar`. Каждый коммит заканчивается строкой `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- Почта не расширяется: `Delivery(channel="email")` заводится только при `deliver=True`.
- Колокольчик остаётся обязательным (422 `E-NTF-01`).
- Миграция — `notifications/0004`, схема `public` (шаг выкатки `migrate_shared`).

## На что смотреть ревьюеру

1. Заголовок или текст со спецсимволами HTML (`ООО «<Альфа> & Ко»`) — экранируется, Telegram не отвечает 400. Тест — задача 4.
2. Текст длиннее лимита Telegram — сообщение режется до 4096 символов с «…», заголовок и кнопка сохраняются. Тест — задача 4.
3. Стенд без https (`http://group.localhost:3000`) — кнопки нет, ссылка последней строкой текста. Тест — задача 4.
4. Учётку выключили или отозвали членство, пока доставка ждала в очереди, — доставка `skipped`, сообщение не уходит. Тест — задача 4.
5. Второй человек привязывает тот же чат; уже использованный код присылают повторно — чат переходит ко второму, повтор отвечает «Ссылка устарела». Тест — задача 5.

---

### Задача 1: Группы событий и выключенные группы в настройках

**Файлы:**
- Создать: `backend/apps/notifications/services/groups.py`
- Изменить: `backend/apps/notifications/models.py` (`ChannelPrefs`)
- Создать: `backend/apps/notifications/migrations/0004_channelprefs_telegram_muted.py` (`makemigrations notifications`)
- Тест: `backend/apps/notifications/tests/test_groups.py`

**Интерфейсы:**
- Выдаёт: `Group(key: str, label: str, icon: str)` (frozen dataclass); `GROUPS: tuple[Group, ...]` в порядке `tasks, calendar, signoff, bpp, tender, hr, conference, digest, other`; `KEYS: frozenset[str]`; `group_of(event: str, target_type: str = "") -> str`; `label_of(key: str) -> str`, `icon_of(key: str) -> str`; поле `ChannelPrefs.telegram_muted: list[str]` (`JSONField(default=list, blank=True)`).

Подписи и значки (точные строки): `tasks` «Задачи и доски» 📋, `calendar` «Календарь» 📅, `signoff` «Согласования» ✅, `bpp` «Закупки и оплаты» 💳, `tender` «Тендеры» 📦, `hr` «Кадры» 👤, `conference` «Конференции» 🎥, `digest` «Утренняя сводка» ☀️, `other` «Прочее» 🔔.

Правило `group_of` — сначала `target_type`: `calendar_event`→`calendar`, `hr_identity_request`/`employee`→`hr`, `conference_session`→`conference`; затем префикс `event`: `tasks.calendar`→`calendar`, `tasks.`→`tasks`, `signoff.`→`signoff`, `bpp.`→`bpp`, `tender.`→`tender`, `hr.`→`hr`, `conference.`→`conference`, `digest.`→`digest`; иначе `other`.

- [ ] **Шаг 1: падающие тесты** в `test_groups.py`:
  - `test_group_of_by_event_prefix`: `group_of("tasks.task") == "tasks"`, `("tasks.task_due")=="tasks"`, `("tasks.calendar_reminder")=="calendar"`, `("signoff.awaiting_you")=="signoff"`, `("bpp.budget_approved")=="bpp"`, `("tender.offer_received")=="tender"`, `("conference.media_ready")=="conference"`, `("digest.daily")=="digest"`, `("nobody.knows")=="other"`.
  - `test_target_type_wins_over_event`: `group_of("tasks.hr_identity_request", "hr_identity_request")=="hr"`, `group_of("tasks.conference_session", "conference_session")=="conference"`, `group_of("tasks.calendar_event", "calendar_event")=="calendar"`.
  - `test_every_known_event_has_a_group` (сторож): обходит `backend/apps/**/*.py` (кроме `tests/` и `migrations/`) через `ast` и собирает (а) строковые константы и литеральный префикс f-строк в аргументе `event=` любого вызова, (б) модульные присваивания `EVENT\w* = "<строка>"`; плюс ключи `apps.signoff.services.engine._CENTER_TITLES`. Учитываются только строки с точкой. Для каждой `group_of(...) != "other"`; сообщение об ошибке перечисляет события без группы и файл.
  - `test_groups_order_and_keys`: `[g.key for g in GROUPS]` равен списку выше; `KEYS` — то же множество.
- [ ] **Шаг 2:** `../.venv/Scripts/python.exe -m pytest apps/notifications/tests/test_groups.py -q` — FAIL (нет модуля).
- [ ] **Шаг 3:** реализовать `groups.py`, добавить поле `telegram_muted` и миграцию `0004`.
- [ ] **Шаг 4:** тот же прогон — PASS; `../.venv/Scripts/python.exe manage.py makemigrations notifications --check --dry-run` (с переменными dev-БД из CLAUDE.md) — «No changes detected».
- [ ] **Шаг 5: коммит** `feat(notifications): группы событий для Telegram`.

### Задача 2: Ссылка на первоисточник под получателя

**Файлы:**
- Создать: `backend/apps/notifications/services/links.py`
- Изменить: `backend/apps/notifications/services/digest.py` (`_link_company`, `_absolute` переезжают в `links`, digest импортирует)
- Изменить: `backend/apps/notifications/services/center.py` (`notify`: пустой `url` → `links.path_for`)
- Изменить: `backend/apps/notifications/services/delivery.py` (`_send_email`: ссылка через `links.absolute_for`; `_absolute` удалить)
- Тест: `backend/apps/notifications/tests/test_links.py`, `backend/apps/notifications/tests/test_links_mirror.py`

**Интерфейсы:**
- Выдаёт: `PATHS: dict[str, str]` — шаблоны с `{id}`: `task` `/tasks/{id}`, `calendar_event` `/calendar?event={id}`, `employee` `/hr/employees/{id}`, `chat` и `messenger_room` `/messenger?room={id}`, `conference_session` `/conference/history/{id}`, `email_message` `/email`, `hr_identity_request` `/hr/identity-requests?request={id}`.
- `path_for(target_type: str, target_id: str) -> str` — `""`, если правила нет или шаблону нужен `{id}`, а он пуст.
- `link_company(user_id: int, slug: str | None) -> str | None` — перенос `digest._link_company` без изменений поведения.
- `absolute(path: str, slug: str | None) -> str` — перенос `digest._absolute`.
- `absolute_for(user_id: int, slug: str | None, path: str) -> str` = `absolute(path, link_company(user_id, slug))`.

- [ ] **Шаг 1: падающие тесты** `test_links.py`:
  - `test_path_for_known_types`: `path_for("task","5")=="/tasks/5"`, `("calendar_event","9")=="/calendar?event=9"`, `("hr_identity_request","3")=="/hr/identity-requests?request=3"`, `("email_message","")=="/email"`, `("task","")==""`, `("unknown","1")==""`.
  - `test_notify_fills_missing_url`: `interface.notify(recipients=[7], event="tasks.task", title="t", company_slug=None, target_type="task", target_id="5", deliver=False)` → `Notification.url == "/tasks/5"`; переданный явно `url` не перезаписывается.
  - `test_absolute_for_uses_company_subdomain`: компания `htq-kz` с псевдонимом `htq`, `PUBLIC_BASE_URL="https://htq.group"`, членство пользователя со входом → `absolute_for(uid, "htq-kz", "/tasks/5") == "https://htq.htq.group/tasks/5"`.
  - `test_absolute_for_bpp_delegation`: компания `ltd` с `bpp_data_company=hq`, у пользователя членство в `ltd` со входом и в `hq` с `login_allowed=False` → ссылка на поддомен `ltd`.
  - `test_absolute_without_company_is_bare_domain`: `absolute_for(uid, None, "/signoff") == "https://htq.group/signoff"`.
  - `test_email_link_points_to_company_subdomain`: письмо по уведомлению компании содержит адрес поддомена (дополнить `test_delivery.py::test_email_is_sent_once` не нужно — отдельный тест).
  - Фикстуры компаний и членств — по образцу `apps/notifications/tests/test_digest.py`.
- [ ] **Шаг 2: сторож зеркала** `test_links_mirror.py` (образец — `apps/tasks/tests/test_transitions_mirror.py`, `skipif` без каталога `frontend`): из `frontend/src/api/tasks.ts` вырезать тело между `export const notificationTargetUrl` и следующим `export const`, собрать `re.findall(r"n\.target_type === '(\w+)'", body)`; `set(...) == set(PATHS)`.
- [ ] **Шаг 3:** `pytest apps/notifications/tests/test_links.py apps/notifications/tests/test_links_mirror.py -q` — FAIL.
- [ ] **Шаг 4:** реализовать `links.py`, перевести на него `digest.py` и `_send_email`, в `center.notify` — `url = url or links.path_for(target_type, target_id)` до создания строк.
- [ ] **Шаг 5:** `pytest apps/notifications -q` — PASS (в т.ч. прежние `test_digest.py`, `test_delivery.py`).
- [ ] **Шаг 6: коммит** `feat(notifications): ссылка уведомления вычисляется на сервере и ведёт в компанию получателя`.

### Задача 3: Почта отдельно, Telegram — по группам

**Файлы:**
- Изменить: `backend/apps/notifications/services/center.py` (`notify`)
- Изменить: `backend/apps/notifications/interface.py` (докстринг `notify`: `deliver` = «слать на почту»)
- Изменить (только комментарии «только колокольчик»): `backend/apps/tasks/services/task_notify.py` (`DELIVER`), `backend/apps/tasks/interface.py` (`push_notification`), `backend/apps/signoff/services/engine.py` (`_notify_center`), `backend/apps/tender/services/tenders/notices.py` если там такой же комментарий
- Тест: `backend/apps/notifications/tests/test_center.py`

**Интерфейсы:**
- Потребляет: `groups.group_of`, `ChannelPrefs.telegram_muted` (задача 1); `telegram.is_linked(user_id) -> bool` (есть).
- Выдаёт: правило — `Delivery(telegram)` заводится, если `prefs.telegram and is_linked(user_id) and group_of(event, target_type) not in prefs.telegram_muted`; `Delivery(email)` — если `deliver and prefs.email`.

- [ ] **Шаг 1: тесты** в `test_center.py`:
  - переписать `test_channels_follow_prefs`: добавить `TelegramLink(user_id=7, chat_id="555")`; ожидание прежнее `{"telegram"}`.
  - заменить `test_bell_only_notification_has_no_deliveries` на `test_deliver_false_skips_email_but_not_telegram`: `ChannelPrefs(user_id=7, email=True, telegram=True)` + привязка; `_notify(deliver=False)` → каналы `{"telegram"}`.
  - `test_deliver_false_without_telegram_has_no_deliveries`: без привязки `_notify(deliver=False)` → доставок нет.
  - `test_telegram_without_link_is_not_queued`: `prefs.telegram=True`, привязки нет → только `email`.
  - `test_muted_group_is_not_sent_to_telegram`: `telegram_muted=["bpp"]`, событие `bpp.request_submitted` → только `email`; событие `tasks.task` с `deliver=False` → `telegram`.
- [ ] **Шаг 2:** `pytest apps/notifications/tests/test_center.py -q` — новые FAIL.
- [ ] **Шаг 3:** изменить цикл в `center.notify` по правилу выше; поправить комментарии в соседних аппках (смысл: «почта — нет; Telegram — по группам получателя»).
- [ ] **Шаг 4:** `pytest apps/notifications apps/tasks/tests/test_task_notify.py -q` (если такого файла нет — `apps/tasks -k notif -q`) — PASS.
- [ ] **Шаг 5: коммит** `feat(notifications): Telegram получает все события, почта — только важные`.

### Задача 4: Отправка в Telegram — вид, проверка получателя, ошибки

**Файлы:**
- Создать: `backend/apps/notifications/services/telegram_api.py`
- Создать: `backend/apps/notifications/services/telegram_format.py`
- Изменить: `backend/apps/notifications/services/delivery.py` (`_send_telegram`, `deliver`, `RetryLater`)
- Изменить: `backend/apps/notifications/tasks.py` (пауза повтора из исключения)
- Изменить: `backend/apps/notifications/services/telegram.py` (добавить `unlink`)
- Тест: `backend/apps/notifications/tests/test_telegram_send.py`

**Интерфейсы:**
- `telegram_api`: `class TelegramError(Exception)` (перенос из `delivery`, `delivery` реэкспортирует имя); `class TelegramBlocked(TelegramError)` — 403, а также 400 с «chat not found» в `description`; `class TelegramRateLimited(TelegramError)` с атрибутом `retry_after: int` из `parameters.retry_after` (по умолчанию 30); `call(method: str, payload: dict) -> dict` (POST `https://api.telegram.org/bot<token>/<method>`, `timeout=10.0`, возвращает `result`); `send_message(chat_id: str, text: str, *, reply_markup: dict | None = None) -> None` (`parse_mode="HTML"`, `disable_web_page_preview=True`).
- `telegram_format.render(*, group_key: str, company_name: str | None, title: str, text: str, url: str) -> tuple[str, dict | None]` — текст HTML и `reply_markup` или `None`.
- `telegram.unlink(user_id: int) -> bool` — стереть `chat_id`, выключить `prefs.telegram`; `True`, если было что снимать.
- `delivery.RetryLater` получает необязательный `countdown: int | None`; `tasks.deliver` берёт `exc.countdown`, если задан, иначе прежние `60 * (retries + 1)`.

Вид (`render`): строка 1 — `f"{icon} {label}"` и, если есть компания, `f" · {company_name}"`; строка 2 — `<b>{title}</b>`; дальше `text`, если не пуст. Всё подставляемое — через `html.escape`. Кнопка `{"inline_keyboard": [[{"text": "Открыть", "url": url}]]}` — только если `url` начинается с `https://` и хост не `localhost` и не `*.localhost`; иначе непустой `url` — последней строкой текста (экранированный). Если итог длиннее 4096 символов, режется `text` с «…» в конце; шапка, заголовок и строка ссылки не режутся.

`_send_telegram`: нет привязки или токена — `False` (как сейчас). Затем проверка получателя (спецификация §8.5а): `users.get_user_brief(uid)` пуст или `is_active` ложен → `False`; у уведомления есть `company_slug`, и ни он, ни одна компания из `companies.companies_delegating_bpp_to(slug)` не входит в `companies.user_company_slugs(uid)` → `False`. Ссылка: `link_slug = links.link_company(uid, slug)`, `url = links.absolute(note.url, link_slug)`, название — `companies.get_company(link_slug)["name"]`, группа — `groups.group_of(note.event, note.target_type)`.

`deliver`: `TelegramBlocked` → состояние `failed` сразу, `telegram.unlink(recipient_id)`, без повторов и без `fallback`; `TelegramRateLimited` → `RetryLater(countdown=retry_after)` (попытка считается, предел `MAX_ATTEMPTS` действует).

- [ ] **Шаг 1: падающие тесты** `test_telegram_send.py` (httpx подменять `monkeypatch.setattr(telegram_api.httpx, "post", fake)`; `fake` запоминает `json`):
  - `test_message_has_header_title_text_and_button`: компания `htq-kz` «Hi-Tech Qazaqstan», `PUBLIC_BASE_URL="https://htq.group"`, событие `tasks.task`, `url="/tasks/5"` → `text` начинается с `"📋 Задачи и доски · Hi-Tech Qazaqstan\n<b>"`, кнопка с `url` на поддомен и текстом «Открыть», `parse_mode == "HTML"`.
  - `test_html_is_escaped`: заголовок `ООО «<Альфа> & Ко»` → в тексте `&lt;Альфа&gt; &amp; Ко`.
  - `test_long_text_is_cut_to_limit`: текст 10 000 символов → `len(text) <= 4096`, оканчивается на «…», заголовок на месте.
  - `test_non_https_link_goes_to_text`: `PUBLIC_BASE_URL="http://group.localhost:3000"` → `reply_markup` нет, ссылка последней строкой.
  - `test_inactive_user_is_skipped` и `test_revoked_member_is_skipped`: доставка `skipped`, `httpx.post` не вызывался.
  - `test_member_without_login_still_receives`: членство с `login_allowed=False` → `sent`.
  - `test_blocked_bot_unlinks_without_retry`: ответ 403 → `failed`, `attempts == 1`, `TelegramLink.chat_id == ""`, `ChannelPrefs.telegram is False`.
  - `test_rate_limit_retries_after_given_pause`: ответ 429 c `{"parameters": {"retry_after": 7}}` → `RetryLater` с `countdown == 7`.
  - `test_token_never_in_error`: ответ 500 с телом, содержащим токен, → `last_error` содержит `***`, не токен (перенести/сохранить существующий тест, если он есть в `test_delivery.py`).
- [ ] **Шаг 2:** `pytest apps/notifications/tests/test_telegram_send.py -q` — FAIL.
- [ ] **Шаг 3:** реализовать `telegram_api.py`, `telegram_format.py`, `telegram.unlink`, переписать `_send_telegram` и ветки `deliver`, учесть `countdown` в `tasks.deliver`.
- [ ] **Шаг 4:** `pytest apps/notifications -q` — PASS.
- [ ] **Шаг 5: коммит** `feat(notifications): сообщение в Telegram — раздел, заголовок, текст и кнопка «Открыть»`.

### Задача 5: Разговор с ботом и отвязка с портала

**Файлы:**
- Изменить: `backend/apps/notifications/services/telegram.py`
- Изменить: `backend/apps/notifications/views.py` (`telegram_webhook`, `telegram_link` → диспетчер)
- Изменить: `backend/apps/access/self_service.py` (`"telegram_link"` → `"_telegram_link_post": "self", "_telegram_link_delete": "self"`)
- Изменить: `API.md` (раздел `apps.notifications`)
- Тест: `backend/apps/notifications/tests/test_telegram.py`

**Интерфейсы:**
- Потребляет: `telegram_api.send_message`, `telegram.unlink` (задача 4).
- Выдаёт: `telegram.handle_update(update: dict) -> dict | None` — ответ бота в виде тела метода вебхука `{"method": "sendMessage", "chat_id": …, "text": …}` или `None`; `telegram.disconnect(user_id: int) -> None` — `unlink` + сообщение в чат (best-effort, сбой — `fallback("notifications.telegram.goodbye_failed", None, …, expected=True)`).
- Вебхук отвечает `200` и телом `handle_update(...)` или `{"ok": true}`, если ответа нет. Ответ в чат идёт в теле ответа на вебхук (метод Telegram «ответ на вебхук») — без исходящего запроса и без токена; это реализует §8.5 спецификации «быстро, сбой ответа не роняет вебхук».
- `DELETE telegram/link` → `telegram.disconnect(user_id)`, ответ — тот же словарь, что `GET prefs`.

Тексты бота (точно):
- привязано: «Telegram подключён к порталу HTQ: сюда будут приходить уведомления. Выбрать разделы: {PUBLIC_BASE_URL}/settings/notifications» (без `PUBLIC_BASE_URL` — без второго предложения);
- код неверный/устарел/уже использован: «Ссылка устарела. Получите новую на странице настроек уведомлений портала.»;
- не личный чат: «Подключите бота в личном чате с ним — в группы уведомления не отправляются.»;
- `/start` без кода и любой другой текст: «Это бот уведомлений портала HTQ. Чтобы подключиться, нажмите «Подключить Telegram» на странице настроек уведомлений портала.»;
- `/stop`: «Уведомления отключены. Подключить снова — на странице настроек уведомлений портала.» (если чат не привязан — тот же текст);
- отключено с портала: «Telegram отключён на портале — уведомления сюда больше не придут.»

Правила привязки: только `message.chat.type == "private"` (иначе код не тратится); успех — у других учёток с этим `chat_id` чат стирается и `prefs.telegram` выключается, у этой — `chat_id` сохраняется, код стирается, `ChannelPrefs.telegram = True` (`update_or_create`). Обновление без `message` или без `text` — `{"ok": true}`.

- [ ] **Шаг 1: тесты** (дополнить `test_telegram.py`; в апдейты добавить `"chat": {"id": 555, "type": "private"}`):
  - `test_link_flow` — дополнительно: ответ вебхука `method == "sendMessage"`, текст начинается с «Telegram подключён», `ChannelPrefs.objects.get(user_id=7).telegram is True`.
  - `test_group_chat_cannot_link`: `type="group"` → чат не привязан, текст «Подключите бота в личном чате…», повтор того же кода из личного чата затем проходит.
  - `test_used_code_is_stale`: второй `/start <тот же код>` → «Ссылка устарела…».
  - `test_same_chat_moves_to_second_user`: пользователи 7 и 8 привязывают чат 555 по очереди → у 7 `chat_id == ""` и `telegram is False`, у 8 — `"555"`.
  - `test_stop_unlinks`: `/stop` → привязки нет, `telegram is False`, текст «Уведомления отключены…».
  - `test_plain_text_gets_help` и `test_update_without_message_is_ok` (`{"edited_message": {...}}` → `{"ok": true}`).
  - `test_delete_link_from_portal`: `DELETE telegram/link` → 200, `telegram_linked is False`; `send_message` вызван с текстом «Telegram отключён на портале…»; при сбое `send_message` ручка всё равно 200.
- [ ] **Шаг 2:** `pytest apps/notifications/tests/test_telegram.py -q` — FAIL.
- [ ] **Шаг 3:** реализовать `handle_update`, `disconnect`, перестроить `complete_link` под правила выше, диспетчер `telegram_link` (`POST` → `_telegram_link_post`, `DELETE` → `_telegram_link_delete`, прочее — 405), запись в `self_service.py`, строки в `API.md` (`DELETE telegram/link`, ответ вебхука).
- [ ] **Шаг 4:** `pytest apps/notifications apps/access/tests/test_gate.py -q` — PASS.
- [ ] **Шаг 5: коммит** `feat(notifications): бот отвечает на привязку, /stop и отвязка с портала`.

### Задача 6: Группы в настройках (API) и регистрация вебхука

**Файлы:**
- Изменить: `backend/apps/notifications/schemas.py` (`PrefsPatch.telegram_groups: Optional[dict[str, bool]] = None`)
- Изменить: `backend/apps/notifications/views.py` (`_prefs_payload`, `_prefs_patch`, текст `E-NTF-01`)
- Создать: `backend/apps/notifications/management/commands/notifications_telegram_webhook.py`
- Создать: `docs/deploy/telegram-bot-runbook.md`
- Изменить: `API.md`
- Тест: `backend/apps/notifications/tests/test_api.py`, `backend/apps/notifications/tests/test_webhook_command.py`

**Интерфейсы:**
- Потребляет: `groups.GROUPS`, `groups.KEYS` (задача 1); `telegram_api.call` (задача 4).
- Выдаёт: в `GET/PATCH prefs` ключ `telegram_groups: [{"key": str, "label": str, "enabled": bool}]` в порядке `GROUPS`. `PATCH` с `telegram_groups: {ключ: bool}` правит только переданные ключи; неизвестный ключ — 422 `E-NTF-04` «Неизвестный раздел уведомлений: {ключ}.» с `fields=[{"field": "telegram_groups", "message": "неизвестный раздел"}]`. Новый текст `E-NTF-01`: «Колокольчик выключить нельзя: это лента всех уведомлений портала.»
- Команда: `notifications_telegram_webhook (--set | --delete | --info)` (взаимоисключающие, одна обязательна). `--set`: `setWebhook` с `url=<PUBLIC_BASE_URL>/api/notifications/v1/telegram/webhook`, `secret_token=NOTIFY_TELEGRAM_WEBHOOK_SECRET`, `allowed_updates=["message"]`; печатает «Вебхук установлен: <адрес>». `--info`: `getWebhookInfo`, печатает `url`, `pending_update_count`, `last_error_message`. Нет токена, секрета или `PUBLIC_BASE_URL` не на `https://` (для `--set`) — `CommandError` с причиной. Токен в выводе — никогда.

- [ ] **Шаг 1: тесты:**
  - `test_api.py::test_prefs_list_telegram_groups`: `GET prefs` → `[g["key"] for g in body["telegram_groups"]]` равен порядку `GROUPS`, все `enabled is True`.
  - `test_api.py::test_patch_telegram_groups_is_partial`: `PATCH {"telegram_groups": {"tasks": false}}` → `tasks` выключен, остальные включены, в БД `telegram_muted == ["tasks"]`; затем `{"tasks": true}` → `telegram_muted == []`.
  - `test_api.py::test_patch_unknown_group_is_422`: `{"telegram_groups": {"nope": false}}` → 422, `code == "E-NTF-04"`.
  - `test_webhook_command.py`: `--set` вызывает `setWebhook` с адресом и секретом (подмена `telegram_api.call`), вывод не содержит токена; `--set` при `PUBLIC_BASE_URL="http://x"` → `CommandError`; без аргументов → ошибка разбора.
- [ ] **Шаг 2:** `pytest apps/notifications/tests/test_api.py apps/notifications/tests/test_webhook_command.py -q` — FAIL.
- [ ] **Шаг 3:** реализовать; ранбук `telegram-bot-runbook.md` — переменные `NOTIFY_TELEGRAM_*` в боевом `.env`, перезапуск backend, `manage.py notifications_telegram_webhook --set`, проверка `--info`, проба привязки, откат `--delete`.
- [ ] **Шаг 4:** тот же прогон — PASS.
- [ ] **Шаг 5: коммит** `feat(notifications): выбор разделов Telegram и команда регистрации вебхука`.

### Задача 7: Страница настроек — статус, отключение, разделы

**Файлы:**
- Изменить: `frontend/src/api/notifications.ts`
- Изменить: `frontend/src/pages/NotificationSettings.tsx`
- Изменить: `frontend/public/locales/ru/translation.json`, `frontend/public/locales/en/translation.json` (ключи `notifications.groups.<ключ>` и новые `notifications.settings.*`)
- Тест: `frontend/src/pages/NotificationSettings.test.tsx`

**Интерфейсы:**
- Потребляет: `GET/PATCH prefs` с `telegram_groups`, `DELETE telegram/link` (задачи 5–6).
- Выдаёт: `type TelegramGroup = { key: string; label: string; enabled: boolean }`; `NotificationPrefs.telegram_groups: TelegramGroup[]`; `NotificationPrefsPatch = { bell?: boolean; email?: boolean; telegram?: boolean; telegram_groups?: Record<string, boolean> }`; `notificationsApi.unlinkTelegram: () => api.delete<NotificationPrefs>(path('telegram/link'))`.

Поведение: запрос настроек с `refetchOnWindowFocus: true`. В строке Telegram при `telegram_linked` — текст «Подключён» и кнопка «Отключить» (`unlinkTelegram`, ответ кладётся в кэш). Под карточкой каналов, когда `prefs.telegram` включён, — карточка «Разделы в Telegram» с переключателем на каждую группу: подпись `t(\`notifications.groups.${key}\`, label)`, `aria-label` — та же подпись, переключение — `savePrefs({ telegram_groups: { [key]: checked } })`. Подсказка колокольчика: «Лента всех уведомлений портала в шапке. Всегда включён». Подсказка Telegram: «Сообщение от бота портала — по выбранным разделам». В шапке файла — комментарий без фразы «события задач… приходят только сюда».

- [ ] **Шаг 1: тесты** (в `prefs.value` добавить `telegram_groups`):
  - `показывает разделы, когда Telegram включён`: `telegram: true, telegram_linked: true` → переключатели «Задачи и доски», «Утренняя сводка» видны.
  - `раздел переключается частично`: клик по «Задачи и доски» → `savePrefs` вызван с `{ telegram_groups: { tasks: false } }`.
  - `без включённого Telegram разделов нет`.
  - `отключение Telegram`: `telegram_linked: true` → кнопка «Отключить» зовёт `unlinkTelegram`.
- [ ] **Шаг 2:** `cd frontend && npx vitest run src/pages/NotificationSettings.test.tsx` — FAIL.
- [ ] **Шаг 3:** реализовать; ключи ru и en.
- [ ] **Шаг 4:** тот же прогон — PASS; `npx eslint src/pages/NotificationSettings.tsx src/api/notifications.ts`; `npx tsc --noEmit -p tsconfig.app.json` — число ошибок не больше, чем до правки (сейчас 141).
- [ ] **Шаг 5: коммит** `feat(frontend): разделы уведомлений в Telegram и отключение бота`.

### Задача 8: Вход сохраняет адрес целиком

**Файлы:**
- Изменить: `frontend/src/pages/Login.tsx:12`
- Тест: `frontend/src/pages/Login.test.tsx` (создать)

**Интерфейсы:**
- Выдаёт: после входа переход на `from.pathname + (from.search ?? '') + (from.hash ?? '')`; без `from` — `/myprofile`, как сейчас.

- [ ] **Шаг 1: тест** `Login.test.tsx`: рендер `Login` с `MemoryRouter initialEntries=[{ pathname: '/login', state: { from: { pathname: '/tasks/board', search: '?card=5' } } }]`, успешный вход (подменить `LoginForm` так, чтобы он сразу звал `onSuccess`, — смотреть его пропсы в `components/LoginForm.tsx`) → текущий адрес `/tasks/board?card=5`.
- [ ] **Шаг 2:** `npx vitest run src/pages/Login.test.tsx` — FAIL.
- [ ] **Шаг 3:** поправить строку 12.
- [ ] **Шаг 4:** PASS.
- [ ] **Шаг 5: коммит** `fix(frontend): после входа ссылка из уведомления открывается с параметрами`.

### Задача 9: Документация и общая проверка

**Файлы:**
- Изменить: `CLAUDE.md` (абзац «Центр уведомлений»: Telegram — все события по группам, почта — `deliver=True`; ссылка — `links.path_for`/`absolute_for`; сторож групп `test_groups.py` и зеркала `test_links_mirror.py`; команда вебхука и ранбук)
- Изменить: `STRUCTURE.md`, если в нём перечислены модули `apps/notifications/services/`

- [ ] **Шаг 1:** правки документации.
- [ ] **Шаг 2:** `cd backend && ../.venv/Scripts/python.exe -m pytest apps/notifications apps/access/tests/test_gate.py apps/core/tests/test_app_isolation.py apps/signoff apps/tasks/tests -q` — PASS (не одновременно с другим pytest).
- [ ] **Шаг 3:** `cd frontend && npx vitest run && npx eslint . -c eslint.ci.config.js` — зелёные.
- [ ] **Шаг 4: коммит** `docs: уведомления в Telegram — CLAUDE.md и структура`.
