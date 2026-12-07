# Доработки по ревью — волна 6 (метрики): план реализации

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Пункт 4 дизайна — «Статистика открытий страниц → Grafana».
- Каждый переход вошедшего пользователя на рабочую страницу один раз сообщает серверу **шаблон** маршрута (`/tasks/:id`, а не `/tasks/42`). Сервер копит дневной счётчик на (день по Алматы, шаблон, компания, пользователь).
- Grafana показывает, что открывают, сколько людей и какие страницы не открывал никто за неделю — по компании или по группе. Строки старше 400 дней уходят ежедневной уборкой.

**Architecture:**
- Один белый список шаблонов в двух копиях: фронтовый литерал `frontend/src/lib/pageViews/pageRoutes.ts` (к маршрутам его привязывает vitest) и бэкендовый `backend/apps/users/page_routes.py` (к литералу его привязывает pytest-зеркало).
- Бэкенд — только `apps.users` (`public`) плюс строка реестра `apps/access/self_service.py` и настройка в `htqweb/settings/base.py`:
  - модель `PageViewDaily` (`users/0006`, expand);
  - ручка `POST users/v1/page-views` — `auth="jwt"` без гейта модуля, `self` в реестре;
  - upsert одним `INSERT … ON CONFLICT … DO UPDATE`, лимит на пользователя;
  - уборка — `apps/users/tasks.py` + data-миграция `users/0007` (не реестр `periodic_tasks.py`);
  - три метрики `htqweb_page_*` в `users/metrics.py` с меткой `company`, которую ставит сама аппка;
  - дашборд `infra/logging/grafana-dashboards/htqweb-usage.json` и свой сторож дашборда.
- Фронт: чистые функции `lib/pageViews/pageViews.ts` (без React) и невидимый `components/PageViewTracker.tsx` в своём `<AppShellGate>` в `App.tsx`. Отправка — `fetch` с `keepalive` и JWT в `Authorization`, мимо общего клиента.

Работа делится на две полосы исполнителей A и B с непересекающимися наборами файлов. Исполнители не коммитят: коммит на задачу делает контроллер по списку файлов задачи (G-«Коммиты»).

**Tech Stack:** Django 5.2.7 + pytest-django (Python 3.14, корневой `.venv`, Postgres `:55432`), `django_celery_beat`, сырой SQL через `django.db.connection`; Grafana 10.4 (провижининг JSON); React ^19.0.0 + Vite + TanStack Query ^5.83.0, `matchRoutes` из `react-router-dom` 6.30.3, vitest ^3.2.4 + @testing-library/react. **Новых npm- и pip-зависимостей нет** (спека G-8): контроллеру ставить в контейнер фронта стенда нечего. Поведение `matchRoutes` (сигнатура `matchRoutes(routes, location, basename?)`, ранжирование «статический сегмент выше параметра») сверено по документации React Router 6.30 через Context7.

**Источники и старшинство:** [дизайн](2026-11-30-review-fixes-design.md) (пункт 4) → [спека волны](2026-12-07-review-fixes-wave6-spec.md) (ред. 4, оценка 8,6; пути и строки сверены с `sanzhar` @ `3d6f8459`, база — HEAD `36c3feb1`) → этот план. Поведение и критерии приёмки — из спеки дословно. Где план кратко пересказывает правило, действует текст спеки; ссылка «спека §2.2 п.3» ведёт туда.

Пути проверены по дереву `36c3feb1`: все изменяемые и «гоняемые» файлы существуют, новые помечены «новый». Последняя миграция `users` — `0005_alter_user_username`; `apps/users/tasks.py` нет; каталога `frontend/src/lib/pageViews/` нет — его создаёт R6.1. Дашбордов в `infra/logging/grafana-dashboards/` — 12. Каталог `.superpowers/` — в `.gitignore`.

**Отступления от спеки (два).** В этих местах главнее план. Других отступлений нет; уточнения У-1…У-5 правил спеки не отменяют.

**1. `cc:完了` у R6.4 — после К-2.** Спека ставит браузерную проверку §2.4 AC-13 перед R6.5 (К-2). Смотреть её осмысленно только на закоммиченном коде обеих полос: стенд с Vite HMR показывает всё рабочее дерево. Поэтому R6.4 коммитится со статусом `cc:WIP`, а `cc:完了` контроллер ставит после К-2 в коммите R6.5 и туда же дописывает хеши R6.0…R6.4 и R6.6. У R6.1, R6.2, R6.3 браузерной проверки нет — `cc:完了` в `Plans.md` перед их коммитом, без хеша. Найденный в К-2 дефект бэкенда или дашборда возвращается полосе A отдельным `fix(…)`, как в G-«Коммиты».

**2. Два файла внутри полосы A правят две задачи — по очереди, через коммит.** Спека даёт R6.2 и R6.3 общие файлы `backend/apps/users/services/page_views_service.py` (R6.2 создаёт с `record`, R6.3 дописывает `purge` и `RETENTION_DAYS`) и `backend/apps/users/tests/test_users_disableable.py` (R6.2 — ручки в перечне и `ENDPOINTS`, R6.3 — абзац докстринга про Celery-задачи). Снимков, как в волнах 3–4, план не заводит. Правило проще, в два шага:
- **R6.3 стартует только после Step 7–8 R6.2** (DoD R6.2 пройден, отчёт сдан). Раньше нельзя: красные тесты R6.3 в дереве (`apps/users/tests/test_page_view*.py`, `test_usage_dashboard.py`) уронили бы прогон всего `apps/users/tests/` в Step 7 R6.2.
- **Два общих файла R6.3 трогает только после коммита R6.2** (контроллер сообщает «R6.2 закоммичена»). Между DoD и коммитом R6.2 R6.3 может делать всё остальное — свои новые файлы, `metrics.py`, дашборд, докстринги `test_invariants.py` и `periodic_tasks.py`.

Так коммит R6.2 собирается из рабочего дерева и несёт ровно её куски (какие куски чьи — таблица ниже).

**Уточнения (не отступления):**
- **У-1 (порядок с зеркалом).** pytest-зеркало R6.2 (`test_page_routes_mirror.py`) читает фронтовый файл R6.1. `skipif` в нём — только на отсутствие **каталога** `frontend` (спека AC-17), поэтому без файла R6.1 зеркало падает `FileNotFoundError`, а не пропускается. Полоса A пишет код R6.2 сразу. Бэкендовую копию `page_routes.py` она собирает и гоняет зеркало, когда R6.1 прошла DoD и лежит в дереве: контроллер сообщает «R6.1 готова». Коммит R6.2 — после коммита R6.1 (спека, строка 20).
- **У-2 (как собрать копию списка).** Копию `page_routes.py` не набирают руками. Её строки печатает однострочник тем же регулярным выражением, что у зеркала (R6.2 Step 6). Фронтовый литерал R6.1 тоже не набирают руками: тест AC-1 в сообщении отказа печатает готовый к вставке литерал (R6.1 Step 2).
- **У-3 (ждущий шаблон при отсеве).** Спека §2.4 п.1 сбрасывает «ждущий» шаблон только при **настоящей** отправке из `trackPageView`. Если переход с токеном отсеян (тот же шаблон за 5 с), ждущий остаётся до `flushPendingPageView`. План реализует текст спеки дословно и случая сверх AC-10a не добавляет.
- **У-4 (уровень проверок).** Имена тестов, сверка tsc по путям задачи вместе с её новыми тест-файлами (у новых — ноль), снимки вывода tsc в корневом `.superpowers/r6-snap/<задача>/tsc.txt` (G-9), точки К-1 и К-2 — проверки сверх спеки.
- **У-5 (чистка токена в тестах фронта).** `getAccessToken()` при чтении из `localStorage` пишет cookie `access` (`lib/auth/profileStorage.ts:134-149`, `writeCookie` без `Domain`, `Path=/`). Поэтому `PageViewTrackerGate.test.tsx`, кладущий настоящий токен, в `afterEach` чистит хранилище **напрямую**: `localStorage.clear()` и `document.cookie = 'access=; Expires=Thu, 01 Jan 1970 00:00:00 GMT; Path=/'`. `clearAuthStorage()` (`profileStorage.ts:193`) не годится: она через `void import('@/lib/telemetry').then(...)` (`:200-204`) отложенно шлёт `fetch('/api/users/v1/client-events')` (`telemetry.ts:63-80`) — он попал бы в шпион `fetch` соседнего теста. Вдобавок все проверки считают только вызовы адреса ручки (R6.4, «Сброс моков»).

---

## Полосы исполнителей

Worktree нет, дерево общее, поэтому полосы разведены **по файлам**: ни один файл не правится обеими полосами. Внутри полосы B задачи не делят файлов. Внутри полосы A два файла правят R6.2 и R6.3 по очереди (отступление 2). `Plans.md` не правит ни одна полоса — его ведёт контроллер. Тест-файлы «run» (гоняются без правок) правкой не считаются.

| Полоса | Задачи (порядок исполнения) | Размер | Почему так |
|---|---|---|---|
| **A** | R6.2 → R6.3 | M + L | Весь бэкенд, все миграции, метрики, дашборд и весь pytest (спека G-10), в т.ч. pytest-зеркало, которое **читает** фронтовый файл R6.1. R6.3 стоит на модели и белом списке R6.2 |
| **B** | R6.1 → R6.4 | S + L | Весь фронт. R6.1 маленькая и идёт первой: от неё зависят зеркало A и импорт `PAGE_ROUTES` в R6.4. pytest не запускает |

**Межполосные зависимости и точки контроллера:**
- **R6.1 → A.** Когда R6.1 прошла DoD, контроллер сообщает полосе A «R6.1 готова» (У-1) и коммитит R6.1 первым коммитом задач.
- **Коммит R6.2** — после коммита R6.1. **Старт R6.3** — после Step 7–8 R6.2 (DoD R6.2 пройден). **Коммит R6.3** — после коммита R6.2. Правка двух общих файлов R6.3 — только после коммита R6.2 (отступление 2).
- **Коммит R6.4** — после коммита R6.1 (импорт `PAGE_ROUTES`); от R6.2 не зависит: контракт запроса закреплён спекой (§2.2 п.1–6, §2.4 п.4).
- **R6.6** (контроллер, `ci.yml`) — после коммита R6.3, до К-1: К-1 гоняет и шаг CI.
- **К-1** — коммиты R6.1…R6.4 и R6.6 сделаны, `git status --porcelain` — пусто или только `Plans.md`. Полные проверки обеих сторон.
- **К-2** — браузер, спека §2.4 AC-13, на закоммиченном дереве после К-1.
- **R6.5** (документация) — после К-2, последней. Её делает контроллер; файлы `API.md`, `STRUCTURE.md`, `CLAUDE.md` не правит ни одна другая задача.

Порядок коммитов: R6.0 → R6.1 → R6.2 → R6.3 → R6.6 → R6.4 (R6.4 может уйти и раньше R6.2, как только закоммичена R6.1) → К-1 → К-2 → R6.5.

**Файлы полосы A** (правка или создание; «run» — гоняется без правок), в порядке исполнения:
- R6.2: `backend/apps/users/models.py`, `backend/apps/users/migrations/0006_pageviewdaily.py` (новый), `backend/apps/users/page_routes.py` (новый), `backend/apps/users/services/page_views_service.py` (новый; общий с R6.3), `backend/apps/users/schemas.py`, `backend/apps/users/views.py`, `backend/apps/users/urls.py`, `backend/apps/access/self_service.py`, `backend/htqweb/settings/base.py`; тесты — `backend/apps/users/tests/test_page_views.py` (новый), `backend/apps/users/tests/test_page_routes_mirror.py` (новый), `backend/apps/users/tests/test_users_disableable.py` (дописать; общий с R6.3); run — `apps/access/tests/test_gate.py`, `apps/core/tests/test_app_isolation.py`, `apps/core/tests/test_invariants.py`, `apps/core/tests/test_platform_today.py`, `apps/users/tests/test_module_gate.py`, `apps/users/tests/test_contract_parity.py`, `apps/users/tests/test_schema_introspection.py`.
- R6.3: `backend/apps/users/tasks.py` (новый), `backend/apps/users/migrations/0007_page_views_purge_periodic_task.py` (новый), `backend/apps/users/services/page_views_service.py` (дописать `purge`), `backend/apps/users/metrics.py`, `infra/logging/grafana-dashboards/htqweb-usage.json` (новый), докстринги — `backend/apps/users/tests/test_users_disableable.py` (`:40-44`), `backend/apps/core/tests/test_invariants.py` (`:121`), `backend/apps/core/periodic_tasks.py` (`:43-45`); тесты — `backend/apps/users/tests/test_page_view_metrics.py`, `backend/apps/users/tests/test_page_views_purge.py`, `backend/apps/users/tests/test_usage_dashboard.py` (новые); run — `apps/core/tests/test_metrics_are_observed.py`, `test_metrics.py`, `test_invariants.py`, `test_periodic_tasks.py`, `test_app_isolation.py`, `test_platform_today.py`; `./scripts/check-monitoring-config.sh`.

**Файлы полосы B:**
- R6.1: `frontend/src/lib/pageViews/pageRoutes.ts` (новый, каталог новый); тест — `frontend/src/lib/pageViews/__tests__/pageRoutes.test.ts` (новый); run — `src/app/routing/routeDefinitions.test.ts`, `src/features/bpp/modules.test.ts`, `src/features/tender/modules.test.ts`.
- R6.4: `frontend/src/lib/pageViews/pageViews.ts` (новый), `frontend/src/components/PageViewTracker.tsx` (новый), `frontend/src/App.tsx`; тесты — `frontend/src/lib/pageViews/__tests__/pageViews.test.ts` (новый), `frontend/src/components/__tests__/PageViewTracker.test.tsx` (новый), `frontend/src/components/__tests__/PageViewTrackerGate.test.tsx` (новый), `frontend/src/app/components/__tests__/AppShellGate.test.tsx` (одна правка — `'PageViewTracker'` в списке `inGate`, `:65`); run — `src/lib/telemetry.test.ts`, `src/lib/pageViews/__tests__/pageRoutes.test.ts`.

**Контроллер:** `Plans.md` (все задачи), R6.0 (`Plans.md`, спека, план), R6.6 (`.github/workflows/ci.yml`), R6.5 (`API.md`, `STRUCTURE.md`, `CLAUDE.md`).

**Общие файлы полосы A — чьи куски:**

| Файл | R6.2 | R6.3 |
|---|---|---|
| `services/page_views_service.py` | создаёт: докстринг модуля, импорты, `_TABLE`, `_UPSERT`, `record(...)` | дописывает: `from datetime import timedelta` (если нет), `RETENTION_DAYS = 400`, `purge() -> int`; строки R6.2 не меняет |
| `tests/test_users_disableable.py` | `:3` («24 url() lines» → «22»); перечень `:19-34` — новая строка `21. page-views (+ /)  POST x2` после `20. users/options/`; `:36` («20 url() lines -> 24» → «22 … -> 26»); комментарий `:62-64` («24 entries covering all 20» → «26 … 22»); две строки `ENDPOINTS` (`POST page-views`, `POST page-views/`); `assert len(ENDPOINTS) == 26` | абзац докстринга `:40-44` («Background-task disableability doesn't apply here…»): теперь есть `apps.users.tasks.purge_page_views`, её отключаемость сторожит `test_invariants.py::test_every_domain_task_guards_disableability_first`; прочие строки R6.2 не меняет |

Пересечений между полосами нет. Сверено по спискам:
- `frontend/src/lib/pageViews/` — `pageRoutes.ts` и его тест создаёт R6.1, `pageViews.ts` и его тест — R6.4. R6.2 только **читает** `pageRoutes.ts` (зеркало), R6.4 только импортирует.
- `routeDefinitions.ts`, `features/bpp/*`, `features/tender/*`, `AppShellGate.tsx`, `UiStyleScope.tsx`, `useActiveProfile.ts`, `profileStorage.ts`, `companySwitch.ts`, `telemetry.ts`, `api/client.ts`, словари не правит никто.
- `rules.yml`, `contact_points.yml`, `templates.yml`, `test_metrics_are_observed.py`, `test_periodic_tasks.py`, `htqweb/logmask.py`, `infra/nginx/default.conf` не правит никто (спека G-4, G-15).

**Статический импорт файлов другой задачи.** Урок волны 2: коммит задачи не должен статически зависеть от незакоммиченного файла другой задачи. Проверено:
- R6.4 импортирует `PAGE_ROUTES` из R6.1 — коммит R6.4 после коммита R6.1.
- R6.2 читает файл R6.1 через `Path(...).read_text` — коммит R6.2 после коммита R6.1.
- `users/metrics.py` (R6.3) импортирует `.page_routes` и `.models.PageViewDaily` (R6.2), `tasks.py` и миграция `0007` (R6.3) — `page_views_service` и `0006` (R6.2) — коммит R6.3 после коммита R6.2.

---

## Global Constraints

Полный текст — спека §1 (G-1…G-17); здесь — то, что исполнитель проверяет сам.

- **G-1 Вид.** Видимой части у волны нет. Страницы, layout, kit (`components/ui/*`), словари не меняются. `App.tsx` получает одну строку — `<AppShellGate><PageViewTracker /></AppShellGate>` — и один импорт. `features/bpp/*`, `features/tender/*` только читаются.
- **G-2 Изоляция.** Правится только `apps.users` и строка `SELF_SERVICE["users"]`. `users/metrics.py` и `page_views_service.py` не импортируют соседних аппок (`apps.*` вне `users`), список компаний для нулевой сетки — из строк просмотров. Ручка — `auth="jwt"` без `module=`, поэтому обязана стоять в реестре с причиной `self`.
- **G-3 Миграции.** Ровно две, обе в `users` (`public`): `0006_pageviewdaily` — только `CreateModel` (+ `AddConstraint`, если так сгенерировал Django); `0007_page_views_purge_periodic_task` — `RunPython`. Шага `migrate_companies` нет. Другая миграция — стоп и вопрос.
- **G-4 Метрики.** Ровно три новых имени без цифр: `page_views_today`, `page_users_today`, `page_users_week` (экспорт — `htqweb_page_*`). Все три — на `htqweb-usage.json` в том же коммите, что `metrics.py` (R6.3). Правил алертов нет.
- **G-5, G-15 Шаблон, а не адрес.** Наружу уходит только строка из `PAGE_ROUTES`. Ни `pathname`, ни `search`, ни `hash`, ни значения параметров — ни в тело, ни в заголовки, ни в консоль. Отсев — в памяти модуля, не в `localStorage`/`sessionStorage`.
- **G-6 Подмены.** Новых подмен нет. Ошибка отправки на фронте глушится (`.catch(() => {})`), как у `lib/telemetry.ts::post`. Недоступное хранилище лимита — уже существующая подмена внутри `ratelimit.hit`.
- **G-7 Тексты.** Текстов интерфейса нет, словари не правятся. Подписи дашборда — по-русски прямо в JSON.
- **G-8 Зависимости.** Новых npm- и pip-пакетов нет. Понадобился — стоп и вопрос.
- **G-9 tsc.** `cd frontend && npx tsc --noEmit -p tsconfig.app.json` (не `tsconfig.json`). База на `36c3feb1` — **124 ошибки**; R6.0 перезамеряет и сохраняет полный вывод в корневой `.superpowers/r6-snap/R6.0/tsc.txt` (из `frontend/` — `../.superpowers/r6-snap/…`; каталог задачи создаёт тот, кто первым в него пишет, `mkdir -p`).

  Исполнитель сверяет **по путям своей задачи, включая новые тест-файлы** (шаблон `<re>` дан в шаге tsc задачи):
  ```bash
  cd frontend && mkdir -p ../.superpowers/r6-snap/<задача>
  npx tsc --noEmit -p tsconfig.app.json > ../.superpowers/r6-snap/<задача>/tsc.txt 2>&1
  grep -E '<re>' ../.superpowers/r6-snap/R6.0/tsc.txt | wc -l      # было
  grep -E '<re>' ../.superpowers/r6-snap/<задача>/tsc.txt | wc -l  # стало: не больше
  grep -E '<re>' ../.superpowers/r6-snap/<задача>/tsc.txt          # глазами: ни одной строки у новых файлов
  ```
  Полное число ≤ базы проверяет контроллер в К-1.
- **G-10 pytest.** Только полоса A и контроллер: `cd backend && ../.venv/Scripts/python.exe -m pytest <файлы> -q`, Postgres `:55432` (`docker compose -f docker-compose.test-local.yml up -d db`; Docker Desktop запущен — дождаться `docker info`). Два pytest одновременно не запускать. Интерпретатор — 3.14: `../.venv/Scripts/python.exe -c "import sys, django; print(sys.version, django.get_version())"` → `3.14…`, `5.2.7`. Тесты ручки — по образцу `apps/users/tests/test_module_gate.py`: фикстура `company_row`, `HTTP_X_HTQ_COMPANY`, токен `issue_token_pair(user, company_slug=slug)["access"]`. «Сегодня» — `pinned_clock(moment, "UTC")` (`backend/conftest.py:135-143`) плюс `settings.PLATFORM_TIME_ZONE = "Asia/Almaty"`. Кэш (`LocMemCache`, счётчики лимита) чистит autouse-фикстура `clear_service_status_cache` (`conftest.py:17-21`) до и после каждого теста.
- **G-11 Git.** Ветки, worktree, `git add/commit/stash/reset/checkout/restore` — нельзя; коммитит контроллер. Сообщение коммита оканчивается `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- **G-12 Известные падения vitest** — ровно те, что замерил R6.0 (список в его коммите). Любое другое падение — своё. Файлы из `frontend/ci-known-failures.txt` волна не трогает.
- **G-13 Проверки в общем дереве.** vitest — **поимённо по тест-файлам задачи** (списки «Files»), не каталогом. tsc (G-9) и eslint (G-14) — по файлам задачи. Полные tsc, vitest, eslint, `npm run build`, pytest и `check-monitoring-config.sh` — у контроллера в К-1.
- **G-14 eslint.** `cd frontend && npx eslint -c eslint.ci.config.js <файлы задачи, включая тест-файлы>` — 0 ошибок, новых предупреждений `react-hooks/*` нет.
- **G-16 Один источник списка.** Фронтовый литерал привязан к `protectedRoutes` и манифестам подмодулей (R6.1 AC-1), бэкендовая копия — к литералу (R6.2 AC-17). Ни одна задача не правит один список без другого.
- **G-17 Агрегат.** Ручки чтения статистики нет, метки `user`/`user_id` у метрик нет, модель в django-admin не регистрируется.
- **G-«Коммиты».** Коммит задачи контроллер собирает строго по её списку «Files» плюс `Plans.md` (`git add <пути>`, не `-A`), как только пройден DoD задачи, — в порядке раздела «Полосы». Статусы — `cc:TODO` → `cc:WIP` (старт) → `cc:完了`: у R6.1, R6.2, R6.3 — перед коммитом; у R6.4 — после К-2 (отступление 1). Найден дефект в К-1 или К-2 — задача возвращается своей полосе: исправление только в её файлах, отдельный коммит `fix(<область>): …`, повтор К-1 (и К-2, если дефект виден в браузере).
- **Проверки в браузере** делает **контроллер** в К-2. Исполнитель их не делает.

## Review Focus

Полный список — спека §4. Каждый пункт закреплён тестом:

1. **Шаблон, а не адрес** (R6.1 AC-5, AC-6; R6.4 AC-1, AC-2, AC-5). Параметры, статический сегмент против параметра (`board`/`:id`, `new`/`:id`), хвостовой `/`, подстраницы `/bpp/…` и `/tender/…` без пункта меню, раздел без подстраницы, неизвестная подстраница, переадресации, публичные маршруты с секретом, `/tasks/automation/shared/:token` — шаблоном.
2. **Списки не расходятся** (R6.1 AC-1…AC-4, AC-7; R6.2 AC-17). Новый маршрут, новая подстраница, устаревшее исключение, порядок, лишняя строка, комментарий внутри массива, слово `PAGE_ROUTES` в шапке.
3. **Граница ввода сервера** (R6.2 AC-5…AC-13). Аноним, refresh вместо access, чужая компания, без компании, архив, неизвестный шаблон без SQL к таблице, тело, метод, лимит (только пишущие, свой счётчик, `Retry-After`, новое окно), гонка upsert.
4. **День и окно** (R6.2 AC-3; R6.3 AC-1, AC-8). 18:59/19:00 UTC; «− 6» в неделе, «− 7» нет; «− 400» остаётся, «− 401» уходит.
5. **Ряды метрик** (R6.3 AC-6…AC-11). Пустая база — ключи есть; дневные — только ненулевые; недельная — полная сетка по компаниям окна; снятый шаблон не попадает, но его компания в сетке есть; два запроса и пять; импорты.
6. **Дашборд и сторожа** (R6.3 AC-12…AC-15, AC-17). Свёртка `max by (company, route)` у каждого вхождения, фильтр компании, переменная `company` с точными полями, `or vector(0)` у stat с `count`, панель `== 0`, источник `prometheus`, уникальные `id`, синтетика отказов, настоящая Grafana, `rules.yml` не тронут.
7. **Отправка на фронте** (R6.4 AC-3…AC-10, AC-12). Отсев по шаблону от последней отправки, StrictMode, смена только `search`/`hash`, без токена, голый домен, ошибки без консоли и исключений, `keepalive` и заголовок, мимо общего клиента.
8. **Периодика общей аппки** (R6.3 AC-2…AC-5, AC-16). Строка `PeriodicTask` с поясом, `get_or_create` не откатывает оператора, задача в Celery, `require_service("users")` первой строкой, реестр тенантной периодики не тронут.
9. **Первая страница и ворота** (R6.4 AC-9a, AC-10a, AC-11, AC-11a; К-2). Ждущий шаблон без токена уходит один раз, отметка отсева — только при отправке; трекер внутри `AppShellGate`, без своего запроса `profile/me`; число на дашборде равно `SUM(views)`.
10. **Общее дерево** — полосы не делят файлов; два общих файла полосы A правятся по очереди через коммит R6.2 (отступление 2); зеркало гоняется, когда R6.1 в дереве (У-1).

---

### Task R6.0: Базовая линия и фаза R6 (контроллер)

**Lane:** контроллер. **Depends:** — (база — HEAD `36c3feb1`, не раньше). Спека, таблица Phase R6, строка R6.0.

- [ ] **Step 1: tsc.** `cd frontend && mkdir -p ../.superpowers/r6-snap/R6.0 && npx tsc --noEmit -p tsconfig.app.json > ../.superpowers/r6-snap/R6.0/tsc.txt 2>&1; grep -c "error TS" ../.superpowers/r6-snap/R6.0/tsc.txt` — ожидается 124.
- [ ] **Step 2: vitest.** `npx vitest run` целиком — поимённый список падающих тестов (записывается то, что есть).
- [ ] **Step 3: eslint.** `npx eslint . -c eslint.ci.config.js` — 0 ошибок.
- [ ] **Step 4: сборка.** `npm run build` — бюджет (`scripts/check-bundle-size.mjs`) не превышен; записать `totalJS` и `totalAssets`.
- [ ] **Step 5: сторожа метрик.** `docker compose -f docker-compose.test-local.yml up -d db`; `cd backend && ../.venv/Scripts/python.exe -m pytest apps/core/tests/test_metrics_are_observed.py apps/core/tests/test_metrics.py apps/core/tests/test_periodic_tasks.py apps/core/tests/test_invariants.py -q` — зелёные; из корня (Bash) `./scripts/check-monitoring-config.sh` — зелёный.
- [ ] **Step 6: Commit** (отдельный, первый в волне, до старта полос): `Plans.md` (фаза R6 уже внесена планировщиком; контроллер дописывает числа базы в строку R6.0), `docs/plans/2026-12-07-review-fixes-wave6-spec.md`, `docs/plans/2026-12-07-review-fixes-wave6-plan.md`.
  ```
  docs(plans): волна 6 доработок по ревью — спека, план, фаза R6

  База: tsc <N> ошибок; vitest — падают: <список или «нет»>; eslint 0;
  build ok, totalJS <X> КБ, totalAssets <Y> КБ; сторожа метрик, периодики
  и инвариантов зелёные; check-monitoring-config.sh — ok.

  Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
  ```

---

### Task R6.1: Белый список шаблонов на фронте — `lib/pageViews/pageRoutes.ts` `[tdd:required]`

**Lane:** B (первая задача полосы). **Depends:** R6.0. Спека §2.1, AC-1…AC-7.

**Files:**
- Create: `frontend/src/lib/pageViews/pageRoutes.ts`.
- Create test: `frontend/src/lib/pageViews/__tests__/pageRoutes.test.ts`.
- Run-only: `frontend/src/app/routing/routeDefinitions.test.ts`, `frontend/src/features/bpp/modules.test.ts`, `frontend/src/features/tender/modules.test.ts`.
- Не трогать: `app/routing/routeDefinitions.ts`, `features/bpp/*`, `features/tender/*`.

**Interfaces:**
- `pageRoutes.ts` — шапка-комментарий (почему литерал: `import.meta.glob(..., { eager: true })` манифестов затащил бы БЗО и тендер в главный чанк; где зеркало — `backend/apps/users/page_routes.py`, сторож `test_page_routes_mirror.py`; как добавлять: новый защищённый маршрут или подстраница — строка здесь и там, переадресация — в `EXCLUDED` теста с причиной), затем
  ```ts
  export const PAGE_ROUTES: readonly string[] = [
    '/admin/...',
    …
  ];
  ```
  По одной строке на шаблон, одинарные кавычки, запятая после каждой, отсортировано `Array.prototype.sort()`, без повторов, **без комментариев внутри массива**. Ни одного `import`, никакого рантайм-кода.
- Тест (всё внутри файла):
  - `LITERAL_RE = /export const PAGE_ROUTES[^=]*=\s*\[(.*?)\];/gs` — одно выражение для обеих полос (спека §2.1 п.1);
  - `parseLiteral(text: string): { routes: string[]; residue: string; matches: number }` — `matches` — число совпадений `LITERAL_RE`; из группы 1 первого совпадения строки `/'([^'\n]*)'/g` → `routes`; `residue` — группа 1 без всех `'…'`;
  - `EXCLUDED: Record<string, string>` — ровно девять записей спеки §2.1 п.2 (путь → причина): `/bpp/*`, `/tender/*`, `/tasks`, `/conference/history`, `/hr/vacancies`, `/hr/applications`, `/hr/offers`, `/email/oauth/callback`, `/companies/choose`;
  - `expectedRoutes(): string[]` — `[...new Set([...protectedRoutes.map((r) => r.path).filter((p) => !(p in EXCLUDED)), ...bppModules.flatMap((m) => m.routes.map((r) => bppMenuHref(r.path))), ...tenderModules.flatMap((m) => m.routes.map((r) => tenderMenuHref(r.path)))])].sort()`;
  - `toLiteral(list: string[]): string` — готовый к вставке текст массива (`  '<шаблон>',\n` на строку) для сообщения отказа AC-1 (У-2);
  - исходник читается `fs.readFileSync(path.resolve(HERE, '../pageRoutes.ts'), 'utf-8')`, `HERE = path.dirname(fileURLToPath(import.meta.url))` (приём `hooks/__tests__/useHRLevelImporters.test.ts:25`).

- [ ] **Step 1: тест (FAIL).** `describe('PAGE_ROUTES')`:
  - `it('равен защищённым маршрутам без исключений плюс все подстраницы /bpp и /tender')` — `expect(PAGE_ROUTES, 'вставьте литерал:\n' + toLiteral(expectedRoutes())).toEqual(expectedRoutes())` (AC-1);
  - `it('ровно девять исключений, у каждого причина')` — ключи `EXCLUDED` равны девяти путям п.2, каждое значение — непустая строка после `trim()` (AC-1);
  - `it('исключения не гниют')` — каждый ключ `EXCLUDED` есть среди `protectedRoutes.map((r) => r.path)`; иначе сообщение с путём «устаревшее исключение» (AC-2);
  - `it('отсортирован и без повторов')` (AC-3);
  - `it('каждый шаблон — по форме, короче 201 знака, без *')` — `/^(\/([a-z0-9-]+|:[A-Za-z]+))+$/`, `length < 201`, `!includes('*')` (AC-4);
  - `it('публичных маршрутов нет, общий шаблон автоматизации — шаблоном')` — пересечение с `publicRoutes.map((r) => r.path)` пусто; явно нет `/supplier/:token`, `/s/f/:token`, `/join/:token`, `/room/:roomId`; есть `/tasks/automation/shared/:token` (AC-5);
  - `it('подстраницы без пункта меню на месте, разделов целиком нет')` — есть `/bpp/requests/:id`, `/bpp/exports/:id`, `/bpp/budgets/new`, `/tender/requests/:id/edit`; нет `/bpp`, `/bpp/*`, `/tender`, `/tender/*` (AC-6);
  - `it('файл — только литерал')` — в исходнике нет `/^\s*import\s/m`; `parseLiteral(src).matches === 1`; `residue` проходит `/^[\s,]*$/`; `routes` равен `[...PAGE_ROUTES]` (AC-7);
  - `it('шапка со словом PAGE_ROUTES = [ не ломает разбор')` — синтетика `"// пример: PAGE_ROUTES = ['/x'];\nexport const PAGE_ROUTES: readonly string[] = [\n  '/a',\n  '/b',\n];\n"` → `matches === 1`, `routes` = `['/a', '/b']`; ещё синтетика с `// комментарий` внутри массива → `residue` не проходит `/^[\s,]*$/` (AC-7).

  Пока файла нет — заготовка `export const PAGE_ROUTES: readonly string[] = [\n];` (без импортов). Запуск: `cd frontend && npx vitest run src/lib/pageViews/__tests__/pageRoutes.test.ts` — падает AC-1 (и AC-5/AC-6), сообщение несёт литерал.
- [ ] **Step 2: литерал.** Скопировать литерал из сообщения отказа Step 1 в массив `pageRoutes.ts` (У-2); глазами — нет `/bpp/*`, `/tender/*`, `/tasks`, публичных. Записать число шаблонов (спека: на `3d6f8459` — 171; если иное — сверить, откуда разница, и написать в отчёте; в тест число не зашивается).
- [ ] **Step 3: PASS.** `npx vitest run src/lib/pageViews/__tests__/pageRoutes.test.ts src/app/routing/routeDefinitions.test.ts src/features/bpp/modules.test.ts src/features/tender/modules.test.ts` — зелёные (падения только из списка R6.0).
- [ ] **Step 4: tsc и eslint.** tsc — по G-9 с `<задача>` = `R6.1`, `<re>` = `lib/pageViews/` — ни одной строки; `npx eslint -c eslint.ci.config.js src/lib/pageViews/pageRoutes.ts src/lib/pageViews/__tests__/pageRoutes.test.ts` — 0 ошибок. Отчёт контроллеру — «R6.1 готова» и число шаблонов (контроллер передаёт полосе A, У-1).
- [ ] **Step 5: Commit** (контроллер; `cc:完了` в `Plans.md` перед коммитом): файлы задачи + `Plans.md`.
  ```
  feat(pages): белый список шаблонов страниц для статистики открытий

  lib/pageViews/pageRoutes.ts — статический отсортированный литерал: защищённые
  маршруты без девяти исключений (разделы /bpp/* и /tender/*, переадресации,
  возврат OAuth, выбор компании) плюс все подстраницы БЗО и тендера, в т.ч.
  без пункта меню; <N> шаблонов. Литерал, а не вычисление — манифесты
  подмодулей не попадают в главный чанк; сторож — pageRoutes.test.ts.

  Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
  ```

---

### Task R6.2: Бэкенд — модель, белый список, ручка `POST users/v1/page-views` `[tdd:required]`

**Lane:** A (первая задача полосы; весь pytest волны). **Depends:** R6.0; зеркало и коммит — после R6.1 (У-1). Спека §2.2, AC-1…AC-18.

**Files:**
- Modify: `backend/apps/users/models.py` — класс `PageViewDaily` в конце файла.
- Create: `backend/apps/users/migrations/0006_pageviewdaily.py` — `cd backend && DJANGO_SETTINGS_MODULE=htqweb.settings.test ../.venv/Scripts/python.exe manage.py makemigrations users --name pageviewdaily`; только `CreateModel` (+ `AddConstraint`, если так сгенерировано).
- Create: `backend/apps/users/page_routes.py`.
- Create: `backend/apps/users/services/page_views_service.py` — `record` (куски R6.2, таблица «Общие файлы полосы A»).
- Modify: `backend/apps/users/schemas.py` — `PageViewIn` рядом с `ClientErrorReport` (`:222`).
- Modify: `backend/apps/users/views.py` — `record_page_view` рядом с `ingest_user_action` (`:727-738`); импорты `from htqweb.tenancy import current_company_or_none`, `from .page_routes import PAGE_ROUTE_SET`, `page_views_service` в блок `from .services import (...)` (`:51`). `ratelimit`, `settings`, `HttpResponse`, `JsonResponse` уже импортированы (`:35-44`).
- Modify: `backend/apps/users/urls.py` — после `client-events` (`:42-43`): `path("page-views", views.record_page_view)`, `path("page-views/", views.record_page_view)` с комментарием (фронт зовёт без `/`, второе написание — как у соседей).
- Modify: `backend/apps/access/self_service.py` — в `SELF_SERVICE["users"]` (`:186-199`) `"record_page_view": "self"` с комментарием «пишет строку только своего `user_id` из токена, параметра „чей“ нет».
- Modify: `backend/htqweb/settings/base.py` — после `HR_FILE_SHARE_OPEN_LIMIT` (`:433`): `USERS_PAGE_VIEW_LIMIT = int(env("USERS_PAGE_VIEW_LIMIT", "120"))` с комментарием (открытий страниц в минуту на пользователя; в compose не выносится).
- Create tests: `backend/apps/users/tests/test_page_views.py`, `backend/apps/users/tests/test_page_routes_mirror.py`.
- Modify test: `backend/apps/users/tests/test_users_disableable.py` — куски R6.2 (таблица «Общие файлы полосы A»); прочие проверки файла не меняются.
- Run-only: `apps/access/tests/test_gate.py`, `apps/core/tests/test_app_isolation.py`, `apps/core/tests/test_invariants.py`, `apps/core/tests/test_platform_today.py`, `apps/users/tests/test_module_gate.py`, `apps/users/tests/test_contract_parity.py`, `apps/users/tests/test_schema_introspection.py`.
- Не трогать: `apps/users/admin.py` (G-17), `htqweb/logmask.py`, `infra/nginx/default.conf`, compose-файлы.

**Interfaces:**
- Модель (спека §2.2 п.1):
  ```python
  class PageViewDaily(models.Model):
      """Открытия страницы по шаблону маршрута за день (волна 6, п.4) — агрегат, не журнал."""
      id = models.BigAutoField(primary_key=True)
      date = models.DateField()
      route = models.CharField(max_length=200)
      company_slug = models.CharField(max_length=32)
      user_id = models.IntegerField()          # голое число, без FK — статистика не держит учётку
      views = models.PositiveIntegerField(db_default=1)

      class Meta:
          constraints = [models.UniqueConstraint(
              fields=["date", "route", "company_slug", "user_id"],
              name="uq_users_page_view_daily")]
  ```
- `page_routes.py`: шапка «копия `frontend/src/lib/pageViews/pageRoutes.ts`, правится вместе с ним, сторож — `test_page_routes_mirror.py`»; `PAGE_ROUTES: tuple[str, ...] = (` по одной строке `"<шаблон>",` в порядке фронта `)`; `PAGE_ROUTE_SET: frozenset[str] = frozenset(PAGE_ROUTES)`.
- `page_views_service.py` (куски R6.2):
  ```python
  from django.db import connection
  from htqweb.platform_time import platform_today
  from apps.users.models import PageViewDaily      # как profile_service.py:68

  _TABLE = PageViewDaily._meta.db_table
  _UPSERT = f"""
  INSERT INTO {_TABLE} (date, route, company_slug, user_id, views)
  VALUES (%s, %s, %s, %s, 1)
  ON CONFLICT (date, route, company_slug, user_id)
  DO UPDATE SET views = {_TABLE}.views + 1
  """

  def record(*, route: str, company_slug: str, user_id: int, day=None) -> None:
      with connection.cursor() as cursor:
          cursor.execute(_UPSERT, [day or platform_today(), route, company_slug, user_id])
  ```
  Белый список сервис **не** проверяет (граница ввода — вьюха).
- `schemas.PageViewIn(BaseModel)`: `route: str = Field(min_length=1, max_length=200)`; `model_config` не задаётся — лишние ключи молча игнорируются (умолчание Pydantic).
- Вьюха (порядок спеки §2.2 п.3 — переносится как есть):
  ```python
  _PAGE_VIEW_BUCKET = "users_page_views"

  @api_view(methods=("POST",), auth="jwt", body=schemas.PageViewIn)
  def record_page_view(request, data: schemas.PageViewIn):
      """Открытие страницы по шаблону (волна 6, п.4). Ничего не журналирует."""
      slug = current_company_or_none()
      if slug is None:                                   # 1. голый домен — без записи
          return HttpResponse(status=204)
      if data.route not in PAGE_ROUTE_SET:               # 2. мусор — без записи и без SQL
          return HttpResponse(status=204)
      user_key = str(request.token.user_id)
      if not ratelimit.hit(_PAGE_VIEW_BUCKET, user_key,  # 3. лимит — только пишущие
                           limit=settings.USERS_PAGE_VIEW_LIMIT, window=60):
          wait = ratelimit.retry_after(_PAGE_VIEW_BUCKET, user_key, 60)
          response = JsonResponse({"detail": f"Слишком много запросов. Повторите через {wait} с.",
                                   "code": "rate_limited"}, status=429)
          response["Retry-After"] = str(wait)
          return response
      page_views_service.record(route=data.route, company_slug=slug,   # 4.
                                user_id=request.token.user_id)
      return HttpResponse(status=204)
  ```
  Тело `api_view` разбирает **до** вызова функции (`htqweb/http.py:256-261`), поэтому неверное тело — 422 при любой компании. Готовый `HttpResponse` `api_view` отдаёт как есть (`_to_response`, `:126`). Ни `logger.*`, ни `AuditLog` (п.8).

- [ ] **Step 1:** `docker info` проходит; `docker compose -f docker-compose.test-local.yml up -d db`; интерпретатор — 3.14 (G-10).
- [ ] **Step 2: `test_page_views.py` (FAIL).** Помощники — `client`, `_mk`, `headers(user, slug)` как в `test_module_gate.py:36-70` (копией в файле); `_post(client, body, **hdr)` — `client.post(f"{BASE}/page-views", data=json.dumps(body), content_type="application/json", **hdr)`; `_rows()` — `list(PageViewDaily.objects.values_list("date", "route", "company_slug", "user_id", "views"))`. Ролей пользователю не выдаётся (самообслуживание). Тесты:
  - `test_records_route_and_returns_204` — 204, `content == b""`, одна строка `(platform_today(), "/tasks/:id", slug, user.id, 1)` (AC-1);
  - `test_second_view_increments` — второй тот же запрос → та же строка, `views == 2`, строк одна; другой шаблон, другой пользователь, другой день (через `pinned_clock`) — по отдельной строке (AC-2);
  - `test_day_is_platform_day` (parametrize: `datetime(2026, 12, 7, 18, 59, tzinfo=UTC)` → `date(2026, 12, 7)`; `datetime(2026, 12, 7, 19, 0, tzinfo=UTC)` → `date(2026, 12, 8)`) — `settings.PLATFORM_TIME_ZONE = "Asia/Almaty"`, `pinned_clock(moment, "UTC")` (AC-3);
  - `test_both_spellings` (parametrize `page-views`, `page-views/`) → 204 и запись (AC-4);
  - `test_unknown_route_writes_nothing` (parametrize `"/tasks/123"`, `"/nope"`, `"/bpp/*"`, `"/supplier/:token"`, `"/tasks"`) — `spy = MagicMock()`, `monkeypatch.setattr(page_views_service, "record", spy)`; под `CaptureQueriesContext(connection)` → 204; ни один `q["sql"]` не содержит `users_pageviewdaily` и не начинается с `INSERT` (после `lstrip().upper()`); `spy.assert_not_called()`; строк нет (AC-5);
  - `test_without_company_header_writes_nothing` (parametrize: токен `issue_token_pair(user, company_slug=slug)` и `issue_token_pair(user)`) — только `HTTP_AUTHORIZATION` → 204, строк нет (AC-6);
  - `test_anonymous_and_refresh_token_rejected` — без `Authorization` → 401; с `["refresh"]` вместо `["access"]` → 401; строк нет (AC-7);
  - `test_token_of_other_company_forbidden` — вторая строка реестра `Company` (как `company_row`, свой слаг), токен на неё, заголовок `company_row` → 403, строк нет (AC-8);
  - `test_invalid_body_422` (parametrize `{}`, `{"route": ""}`, `{"route": "x" * 201}`, `{"route": 5}` и сырое тело `"not json"`) → 422, строк нет; `test_extra_keys_ignored` — `{"route": "/calendar", "extra": 1}` → 204 и запись (AC-9);
  - `test_rate_limit` — `T = 1_765_000_050.0`; `monkeypatch.setattr(ratelimit, "time", SimpleNamespace(time=lambda: clock["t"]))` (`from htqweb import ratelimit`, `from types import SimpleNamespace`, `clock = {"t": T}`); `settings.USERS_PAGE_VIEW_LIMIT = 3`: три `/calendar` → 204, `views == 3`; четвёртый → 429, `json()["code"] == "rate_limited"`, `int(resp["Retry-After"]) >= 1`, `views == 3`; `/nope` сверх лимита → 204; второй пользователь `/calendar` → 204 (свой счётчик); `clock["t"] = T + 60` → первый пользователь снова 204, `views == 4` (AC-10);
  - `test_concurrent_upserts_do_not_lose_views` — `@pytest.mark.django_db(transaction=True)`; один `barrier = threading.Barrier(2, timeout=10)`, общий для обоих потоков; два `threading.Thread`, каждый после `barrier.wait()` зовёт `page_views_service.record(route="/calendar", company_slug="t-race", user_id=1, day=date(2026, 12, 7))` 20 раз и в `finally` — `connection.close()`; после `join` — одна строка, `views == 40` (AC-11);
  - `test_other_methods_405` (parametrize `get`, `put`) → 405 (AC-12);
  - `test_archived_company_forbidden` — `Company.objects.filter(slug=slug).update(status=CompanyStatus.ARCHIVED)` (приём `apps/hr/tests/test_archive_read_only.py:19-22`) → 403, `json()["code"] == "company_archived"`, строк нет (AC-13);
  - `test_table_constraints` — из `information_schema`: у `users_pageviewdaily` есть `UNIQUE` `uq_users_page_view_daily`, его колонки (`key_column_usage`) — `{date, route, company_slug, user_id}`; `column_default` у `views` — `'1'`; ограничений `FOREIGN KEY` у таблицы нет (AC-14);
  - `test_registered_as_self_service` — `SELF_SERVICE["users"]["record_page_view"] == "self"` (AC-15);
  - `test_migrations_in_sync` — `call_command("makemigrations", "users", "--check", "--dry-run")` без `SystemExit`; операции `apps.users.migrations.0006_pageviewdaily` (через `importlib.import_module`) — только `CreateModel` и, возможно, `AddConstraint` (AC-16);
  - `test_view_does_not_log` — `caplog.set_level(logging.DEBUG, logger="apps.users")`; успешный запрос → нет записей с `name.startswith("apps.users")`; `AuditLog.objects.count() == 0` (AC-18).

  Запуск: `cd backend && ../.venv/Scripts/python.exe -m pytest apps/users/tests/test_page_views.py -q` — падают (нет модели и ручки).
- [ ] **Step 3: модель и миграция.** `PageViewDaily`, затем `makemigrations users --name pageviewdaily` (команда — «Files»). В `0006` — только `CreateModel` (+ `AddConstraint`). Не регистрировать в `admin.py`.
- [ ] **Step 4: сервис, схема, вьюха, URL, реестр, настройка** по Interfaces. `page_routes.py` пока — шапка и `PAGE_ROUTES: tuple[str, ...] = ()` (пустой кортеж: тесты Step 2 используют только шаблоны `/tasks/:id`, `/calendar`, которые появятся в Step 6 — до него тесты с записью красные, это ожидаемо).
- [ ] **Step 5: `test_users_disableable.py`.** Куски R6.2 из таблицы «Общие файлы полосы A». `../.venv/Scripts/python.exe -m pytest apps/users/tests/test_users_disableable.py -q` — зелёный (26 случаев 503 + прочие проверки файла).
- [ ] **Step 6: копия списка и зеркало** — когда контроллер сообщил «R6.1 готова» (У-1).
  1. Строки копии (из `backend/`, Bash):
     ```bash
     ../.venv/Scripts/python.exe - <<'EOF'
     import re, pathlib
     src = pathlib.Path("../frontend/src/lib/pageViews/pageRoutes.ts").read_text(encoding="utf-8")
     (body,) = re.findall(r"export const PAGE_ROUTES[^=]*=\s*\[(.*?)\];", src, re.DOTALL)
     for route in re.findall(r"'([^'\n]*)'", body):
         print(f'    "{route}",')
     EOF
     ```
     Вывод — тело кортежа `PAGE_ROUTES` в `page_routes.py` (как есть, порядок не трогать).
  2. `test_page_routes_mirror.py` (приём `apps/notifications/tests/test_links_mirror.py`): `MIRROR = Path(settings.BASE_DIR).parent / "frontend" / "src" / "lib" / "pageViews" / "pageRoutes.ts"`; `pytestmark = pytest.mark.skipif(not MIRROR.parent.parent.parent.parent.is_dir(), reason="нет каталога frontend")` — пропуск только без каталога `frontend` (файл обязан быть). Тесты (AC-17):
     - `test_single_literal` — `re.findall(r"export const PAGE_ROUTES[^=]*=\s*\[(.*?)\];", text, re.DOTALL)` — ровно одно совпадение;
     - `test_literal_has_only_quoted_routes` — после `re.sub(r"'[^'\n]*'", "", group)` остаток проходит `re.fullmatch(r"[\s,]*", …)`;
     - `test_backend_copy_equals_frontend_literal` — `tuple(re.findall(r"'([^'\n]*)'", group)) == page_routes.PAGE_ROUTES`;
     - `test_sorted_unique_and_set` — `list(PAGE_ROUTES) == sorted(set(PAGE_ROUTES))`, `PAGE_ROUTE_SET == frozenset(PAGE_ROUTES)`.
- [ ] **Step 7: PASS.** `cd backend && ../.venv/Scripts/python.exe -m pytest apps/users/tests/test_page_views.py apps/users/tests/test_page_routes_mirror.py apps/users/tests/test_users_disableable.py -q -rs` — зелёные, у зеркала нет `SKIPPED`. Затем отдельными запусками (два pytest одновременно не запускать): `../.venv/Scripts/python.exe -m pytest apps/access/tests/test_gate.py apps/core/tests/test_app_isolation.py apps/core/tests/test_invariants.py apps/core/tests/test_platform_today.py -q`; `../.venv/Scripts/python.exe -m pytest apps/users/tests/ -q` (весь каталог, в т.ч. `test_module_gate.py`, `test_contract_parity.py`, `test_schema_introspection.py` без правок). `DJANGO_SETTINGS_MODULE=htqweb.settings.test ../.venv/Scripts/python.exe manage.py makemigrations --check --dry-run` — «No changes detected».
- [ ] **Step 8:** отчёт контроллеру — DoD пройден, список файлов задачи. С этого момента полоса A начинает R6.3 (отступление 2). Правка `page_views_service.py` и `test_users_disableable.py` под R6.3 — только после сообщения «R6.2 закоммичена» (отступление 2).
- [ ] **Step 9: Commit** (контроллер, после коммита R6.1; `cc:完了` в `Plans.md` перед коммитом): файлы задачи + `Plans.md`.
  ```
  feat(users): POST page-views — дневной счётчик открытий страниц по шаблону

  PageViewDaily (users/0006, expand): день по Алматы, шаблон, компания, user_id
  без FK, views; upsert одним INSERT … ON CONFLICT. Ручка — jwt без гейта
  модуля, self в реестре: без компании и с шаблоном не из page_routes.py —
  204 без записи, лимит USERS_PAGE_VIEW_LIMIT/мин — 429, успех — 204, без
  журнала. page_routes.py — копия pageRoutes.ts, сторож — test_page_routes_mirror.

  Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
  ```

---

### Task R6.3: Уборка, метрики `htqweb_page_*`, дашборд «Использование страниц» `[tdd:required]`

**Lane:** A (вторая задача полосы). **Depends:** R6.2 (модель, белый список). Старт — только после Step 7–8 R6.2 (DoD R6.2 пройден): раньше красные тесты R6.3 уронили бы прогон всего `apps/users/tests/` в Step 7 R6.2. Правка двух общих файлов — после коммита R6.2 (отступление 2). Спека §2.3, AC-1…AC-17.

**Files:**
- Create: `backend/apps/users/tasks.py`.
- Create: `backend/apps/users/migrations/0007_page_views_purge_periodic_task.py` — `makemigrations users --empty --name page_views_purge_periodic_task`, затем тело по образцу `apps/notifications/migrations/0003_redeliver_pending_periodic_task.py` (crontab с поясом — как `apps/core/migrations/0005_daily_digest_periodic_task.py:21-27`).
- Modify: `backend/apps/users/services/page_views_service.py` — куски R6.3 (после коммита R6.2).
- Modify: `backend/apps/users/metrics.py` — `_page_metrics(today)` и три ключа в `collect()`; прежние три ключа и их запросы не меняются; докстринг модуля — абзац про `htqweb_page_*` (метка `company` ставится здесь, сетка нулей, без `require_service`).
- Create: `infra/logging/grafana-dashboards/htqweb-usage.json`.
- Modify (только текст): `backend/apps/users/tests/test_users_disableable.py` (`:40-44`, после коммита R6.2), `backend/apps/core/tests/test_invariants.py` (`:121` — «e.g. apps.users today» заменить аппкой без `tasks.py`: проверить `ls backend/apps/<x>/tasks.py` при правке, иначе пример снять), `backend/apps/core/periodic_tasks.py` (`:43-45` — дописать `users` в перечень общих аппок).
- Create tests: `backend/apps/users/tests/test_page_views_purge.py`, `backend/apps/users/tests/test_page_view_metrics.py`, `backend/apps/users/tests/test_usage_dashboard.py`.
- Run-only: `apps/core/tests/test_metrics_are_observed.py`, `apps/core/tests/test_metrics.py`, `apps/core/tests/test_invariants.py`, `apps/core/tests/test_periodic_tasks.py`, `apps/core/tests/test_app_isolation.py`, `apps/core/tests/test_platform_today.py`; `./scripts/check-monitoring-config.sh`.
- Не трогать: `apps/core/periodic_tasks.py::PERIODIC_TASKS` (только докстринг), `test_metrics_are_observed.py` (`_CONDITIONAL`, `_KNOWN_UNOBSERVED`), `infra/logging/grafana-provisioning/**` (`rules.yml`, `contact_points.yml`, `templates.yml`).

**Interfaces:**
- `page_views_service.py` (куски R6.3): `RETENTION_DAYS = 400`; `def purge() -> int: deleted, _ = PageViewDaily.objects.filter(date__lt=platform_today() - timedelta(days=RETENTION_DAYS)).delete(); return deleted` — «сегодня − 400» остаётся.
- `tasks.py`:
  ```python
  from celery import shared_task
  from apps.core.services import require_service
  from apps.users.services import page_views_service

  @shared_task
  def purge_page_views() -> int:
      require_service("users")
      return page_views_service.purge()
  ```
  Имя задачи по умолчанию — `apps.users.tasks.purge_page_views`. `apps.core` — общая основа, импорт `apps.core.services` разрешён сторожем изоляции (как в задачах соседних аппок).
- `0007`: `TASK_NAME = "users.purge_page_views"`; `create_periodic_task(apps, schema_editor)` — `CrontabSchedule.objects.get_or_create(minute="20", hour="3", day_of_week="*", day_of_month="*", month_of_year="*", timezone="Asia/Almaty")`, `PeriodicTask.objects.get_or_create(name=TASK_NAME, defaults={"task": "apps.users.tasks.purge_page_views", "crontab": schedule, "enabled": True, "description": "Уборка статистики открытий страниц старше 400 дней (волна 6, п.4): строки users_pageviewdaily с датой раньше «сегодня − 400» по Алматы."})`; `remove_periodic_task` — удаление по `name`; `dependencies = [("users", "0006_pageviewdaily"), ("django_celery_beat", "__latest__")]`; докстринг — «общая аппка: выполняет `migrate_shared`, в реестр `apps/core/periodic_tasks.py` не входит».
- `metrics.py`:
  ```python
  from datetime import date, timedelta
  from django.db.models import Count, Sum
  from htqweb.platform_time import platform_today
  from .models import PageViewDaily, User, UserStatus
  from .page_routes import PAGE_ROUTES, PAGE_ROUTE_SET

  _PAGE_LABELS = ["company", "route"]
  WEEK_DAYS = 7

  def _page_metrics(today: date) -> dict:
      day_rows = (PageViewDaily.objects.filter(date=today)
                  .values("company_slug", "route")
                  .annotate(views=Sum("views"), users=Count("user_id", distinct=True)))   # запрос 1
      week_rows = (PageViewDaily.objects
                   .filter(date__gte=today - timedelta(days=WEEK_DAYS - 1), date__lte=today)
                   .values("company_slug", "route")
                   .annotate(users=Count("user_id", distinct=True)))                       # запрос 2
      ...
  ```
  Ряды (спека §2.3 п.4): дневные — только строки с `route in PAGE_ROUTE_SET` (нулей нет по построению); недельная — `companies = {r["company_slug"] for r in week}` (по **любым** строкам окна, AC-9), `users_by = {(c, r): n for … if r in PAGE_ROUTE_SET}`, значения `[((c, route), users_by.get((c, route), 0)) for c in sorted(companies) for route in PAGE_ROUTES]`. Результат — три ключа `page_views_today`, `page_users_today`, `page_users_week`, у каждого `help` (тексты спеки), `labels: ["company", "route"]`, `values` (может быть `[]`). `collect()` зовёт `_page_metrics(platform_today())` и сливает словарь с прежним результатом. `require_service` не зовётся. Импорты — только stdlib, `django.*`, `htqweb.platform_time`, относительные уровня 1 (AC-10).
- Дашборд `htqweb-usage.json` (спека §2.3 п.5): `uid: "htqweb-usage"`, `title: "HTQWeb — Использование страниц"`, `tags: ["htqweb", "business", "usage"]`, `editable: true`, `graphTooltip: 1`, `schemaVersion: 39`, `version: 1`, `refresh: "5m"`, `time: {"from": "now-24h", "to": "now"}`, `timezone: ""`, `annotations: {"list": []}`; `description` — откуда числа (`apps/users/metrics.py`, beat раз в 60 с, день по Алматы, пустая панель = сборщик не считал, а не ноль; серии отдают два процесса — каждое выражение сначала `max by (company, route)`; при «All» человек из двух компаний считается дважды). `templating.list` — переменная `company`, поля один в один как `htqweb-tender.json:25-51`, но `definition` и `query.query` = `label_values(htqweb_page_users_week, company)`. Панели (источник `{"type": "prometheus", "uid": "prometheus"}`, у целей `refId: "A"`):

  | id | type | title | expr | прочее |
  |---|---|---|---|---|
  | 1 | stat | Открытий страниц сегодня | `sum(max by (company, route) (htqweb_page_views_today{company=~"$company"})) or vector(0)` | `gridPos` x0 y0 w8 h4 |
  | 2 | stat | Страниц, открытых за неделю | `count(sum by (route) (max by (company, route) (htqweb_page_users_week{company=~"$company"})) > 0) or vector(0)` | x8 y0 w8 h4 |
  | 3 | stat | Страниц без открытий за неделю | `count(sum by (route) (max by (company, route) (htqweb_page_users_week{company=~"$company"})) == 0) or vector(0)` | x16 y0 w8 h4 |
  | 4 | table | Топ-20 страниц по открытиям сегодня | `topk(20, sum by (route) (max by (company, route) (htqweb_page_views_today{company=~"$company"})))` | `instant: true`, `format: "table"`; x0 y4 w8 h12 |
  | 5 | table | Топ-20 страниц по пользователям сегодня | `topk(20, sum by (route) (max by (company, route) (htqweb_page_users_today{company=~"$company"})))` | так же; x8 y4 w8 h12 |
  | 6 | table | Топ-20 страниц по пользователям за неделю | `topk(20, sum by (route) (max by (company, route) (htqweb_page_users_week{company=~"$company"})))` | так же; x16 y4 w8 h12 |
  | 7 | table | Неиспользуемые страницы (0 пользователей за 7 дней) | `sum by (route) (max by (company, route) (htqweb_page_users_week{company=~"$company"})) == 0` | так же; сортировка по `route` (`options.sortBy: [{"displayName": "route", "desc": false}]`); x0 y16 w12 h12 |
  | 8 | timeseries | Открытия за сутки, нарастающим | `sum(max by (company, route) (htqweb_page_views_today{company=~"$company"}))` | `description`: «пила: в полночь по Алматы счётчик дня начинается заново»; x12 y16 w12 h12 |

  Строк (`type: row`) нет — проще и не нужны. Правил алертов нет.
- Сторож дашборда `test_usage_dashboard.py` — чистые функции в файле, чтобы синтетика AC-17 шла без файла:
  - `NAMES = ("htqweb_page_views_today", "htqweb_page_users_today", "htqweb_page_users_week")`;
  - `expr_violations(expr: str) -> list[str]` — для каждого имени из `NAMES`: число вхождений `re.findall(rf"\b{name}\b", expr)` равно числу совпадений `rf'max by \(company, route\) \({name}\{{[^}}]*company=~"\$company"[^}}]*\}}\)'`; иначе строка нарушения;
  - `stat_violations(panel: dict) -> list[str]` — у `type == "stat"`, если в `expr` есть `count(`, выражение (после `rstrip()`) кончается на `or vector(0)`;
  - `walk(panels)` — обход вложенных `panels`, как `_dashboard_targets` (`test_metrics_are_observed.py:298-311`).

- [ ] **Step 1: тесты уборки и периодики (FAIL).** `test_page_views_purge.py` (строки — `PageViewDaily.objects.create(...)` с явной датой; «сегодня» — `pinned_clock(datetime(2026, 12, 7, 6, 0, tzinfo=UTC), "UTC")` + `settings.PLATFORM_TIME_ZONE = "Asia/Almaty"`):
  - `test_purge_keeps_400_days` — даты `2025-11-01` (−401), `2025-11-02` (−400), `2026-12-07`; `purge_page_views()` возвращает 1, остались две последние (AC-1);
  - `test_purge_refuses_when_users_disabled` — `ServiceStatus.objects.update_or_create(app_label="users", defaults={"enabled": False})` → `pytest.raises(ServiceDisabled)`, строки целы (AC-2);
  - `test_periodic_task_row_from_migration` — `PeriodicTask.objects.get(name="users.purge_page_views")`: `task == "apps.users.tasks.purge_page_views"`, `enabled`, crontab `minute == "20"`, `hour == "3"`, `day_of_week == day_of_month == month_of_year == "*"`, `str(crontab.timezone) == "Asia/Almaty"` (AC-3);
  - `test_task_registered_in_celery` — `celery_app.loader.import_default_modules()`; `"apps.users.tasks.purge_page_views" in celery_app.tasks` (приём `test_periodic_tasks.py:202-206`) (AC-3);
  - `test_migration_rerun_keeps_operator_choice` — строку выключить и перевести на другой crontab (`CrontabSchedule.objects.create(minute="0", hour="5", timezone="Asia/Almaty")`); `importlib.import_module("apps.users.migrations.0007_page_views_purge_periodic_task").create_periodic_task(django.apps.apps, None)`; строка по-прежнему `enabled=False` и со своим crontab; строк с этим `name` — одна (AC-4);
  - `test_not_in_tenant_registry` — `"users.purge_page_views" not in {spec.name for spec in PERIODIC_TASKS}` (у записей реестра поле `name`, `periodic_tasks.py:73`) (AC-5).

  Запуск: `cd backend && ../.venv/Scripts/python.exe -m pytest apps/users/tests/test_page_views_purge.py -q` — падают.
- [ ] **Step 2: тесты метрик (FAIL).** `test_page_view_metrics.py` (строки — `PageViewDaily.objects.create`; «сегодня» закреплено, как в Step 1):
  - `test_empty_table_has_all_keys` — `collect()`: три новых ключа, у каждого `labels == ["company", "route"]`, `values == []`; `users`, `users_pending_stale`, `users_superusers` на месте с прежними `help`/`labels` (AC-6);
  - `test_rows_and_grid` — данные AC-7 (`a`: `/tasks/:id` сегодня у 1 (`views=3`) и 2 (`views=1`), `/calendar` вчера у 1; `b`: `/calendar` 8 дней назад у 3): `dict(page_views_today) == {("a", "/tasks/:id"): 4}`, `dict(page_users_today) == {("a", "/tasks/:id"): 2}`; в недельной `("a", "/tasks/:id") == 2`, `("a", "/calendar") == 1`, остальные ряды `a` — 0, рядов `a` ровно `len(PAGE_ROUTES)`; ни одного ряда `b` (AC-7);
  - `test_week_border` — строка «сегодня − 6» в недельной есть, «сегодня − 7» — нет (AC-8);
  - `test_today_is_platform_day` (parametrize 18:59 / 19:00 UTC 07.12) — строки за 07.12 и 08.12; при 18:59 в `*_today` только 07.12, при 19:00 — только 08.12 (AC-8);
  - `test_unknown_route_not_exported_but_company_in_grid` — строка `("c", "/old/page")` сегодня: ни в одной метрике нет ряда с `/old/page`; в недельной есть `len(PAGE_ROUTES)` нулевых рядов компании `c` (AC-9);
  - `test_query_counts` — `django_assert_num_queries(2)` вокруг `_page_metrics(today)`, `django_assert_num_queries(5)` вокруг `collect()` (AC-10);
  - `test_metrics_imports_only_allowed` — `ast` по `apps/users/metrics.py`: `ImportFrom` с `level == 1` — разрешено; `ImportFrom`/`Import` с `level == 0` — модуль `__future__`, из `sys.stdlib_module_names`, начинается с `django.` или равен `django`, или ровно `htqweb.platform_time`; всё прочее (`apps.*`, иные `htqweb.*`) — нарушение (AC-10);
  - `test_collect_all_and_export` — `from apps.core import metrics as business`; `values = business.collect_all()`; `{"page_views_today", "page_users_today", "page_users_week"} <= set(values["users"])`; `business.store(values)`, `business.refresh()`; имена семейств `list(business.BusinessMetricsCollector().collect())` содержат три `htqweb_page_*`, у их сэмплов метки `company` и `route` (данные — одна строка сегодня, чтобы сэмплы были) (AC-11).

  `test_usage_dashboard.py` (`DASHBOARD = Path(settings.BASE_DIR).parent / "infra" / "logging" / "grafana-dashboards" / "htqweb-usage.json"`; `skipif` без каталога `infra/logging`, как `_skip_without_infra`):
  - `test_dashboard_valid_json_and_uid` — `json.loads`, `uid == "htqweb-usage"` (AC-13);
  - `test_company_variable` — `var["type"] == "query"`, `var["definition"] == "label_values(htqweb_page_users_week, company)"`, `var["query"]["query"]` — то же, `var["datasource"] == {"type": "prometheus", "uid": "prometheus"}`, `includeAll` и `multi` истинны, `allValue == ".*"` (AC-13);
  - `test_every_series_folded_and_filtered` — по всем целям `walk(...)`: `expr_violations(expr) == []`; объединение всех `expr` содержит все три имени (AC-13);
  - `test_count_stats_end_with_vector_zero` — `stat_violations` по всем панелям пусто (AC-13);
  - `test_unused_pages_panel` — есть `expr` с `htqweb_page_users_week` и `== 0` (AC-13);
  - `test_datasource_and_ids` — у каждой цели и панели с `datasource` — `uid == "prometheus"`; `id` панелей уникальны (AC-13);
  - `test_rules_untouched` — в `infra/logging/grafana-provisioning/alerting/rules.yml` нет `htqweb_page_` (AC-14);
  - `test_guard_rejects_synthetic` — `expr_violations('sum by (route) (htqweb_page_users_week{company=~"$company"})')` не пусто; `expr_violations('sum(max by (company, route) (htqweb_page_views_today{company=~"$company"})) + sum(htqweb_page_views_today{company=~"$company"})')` не пусто; `stat_violations({"type": "stat", "targets": [{"expr": 'count(max by (company, route) (htqweb_page_users_week{company=~"$company"}) == 0)'}]})` не пусто; восемь выражений таблицы Interfaces — `expr_violations` пусто (AC-17).

  Запуск: `../.venv/Scripts/python.exe -m pytest apps/users/tests/test_page_view_metrics.py apps/users/tests/test_usage_dashboard.py -q` — падают (ключей и файла нет).
- [ ] **Step 3: метрики и дашборд — в одной правке** (G-4): `metrics.py` по Interfaces и `htqweb-usage.json` по таблице. Сразу после — `../.venv/Scripts/python.exe -m pytest apps/users/tests/test_page_view_metrics.py apps/users/tests/test_usage_dashboard.py apps/core/tests/test_metrics_are_observed.py -q` — зелёные (AC-6…AC-13, AC-17; `test_metrics_are_observed.py` без правок, AC-12).
- [ ] **Step 4: `tasks.py` и миграция `0007`** по Interfaces; `page_views_service.purge` и правка докстринга `test_users_disableable.py` — **только после сообщения «R6.2 закоммичена»** (отступление 2). Докстринги `test_invariants.py:121` и `periodic_tasks.py:43-45`. Step 1 — зелёный.
- [ ] **Step 5: PASS.** `../.venv/Scripts/python.exe -m pytest apps/users/tests/test_page_views_purge.py apps/users/tests/test_page_view_metrics.py apps/users/tests/test_usage_dashboard.py -q -rs` — зелёные, у сторожа дашборда нет `SKIPPED`. Затем отдельными запусками: `../.venv/Scripts/python.exe -m pytest apps/core/tests/test_metrics_are_observed.py apps/core/tests/test_metrics.py apps/core/tests/test_invariants.py apps/core/tests/test_periodic_tasks.py apps/core/tests/test_app_isolation.py apps/core/tests/test_platform_today.py -q` (AC-12, AC-16 — `test_every_domain_task_guards_disableability_first` видит `users.tasks.purge_page_views`); `../.venv/Scripts/python.exe -m pytest apps/users/tests/ -q`. `DJANGO_SETTINGS_MODULE=htqweb.settings.test ../.venv/Scripts/python.exe manage.py makemigrations --check --dry-run` — «No changes detected».
- [ ] **Step 6: Grafana.** Из корня (Bash): `./scripts/check-monitoring-config.sh` — зелёный (AC-15; поднимает и гасит временный контейнер Grafana). `git diff --quiet HEAD -- infra/logging/grafana-provisioning/ && echo UNTOUCHED` — `UNTOUCHED` (AC-14).
- [ ] **Step 7: Commit** (контроллер, после коммита R6.2; `cc:完了` в `Plans.md` перед коммитом): файлы задачи + `Plans.md`.
  ```
  feat(users): метрики htqweb_page_*, дашборд «Использование страниц», уборка старше 400 дней

  users/metrics.py: htqweb_page_views_today, htqweb_page_users_today (только
  ненулевые) и htqweb_page_users_week (сетка «шаблон × компания с просмотрами
  за неделю» с нулями), метка company ставится самой аппкой, два запроса.
  Дашборд htqweb-usage: каждое выражение сначала max by (company, route) —
  серии отдают backend-web и backend-asgi; сторож test_usage_dashboard.
  Уборка — apps.users.tasks.purge_page_views, ежедневно 03:20 по Алматы
  (users/0007, data-миграция общей аппки, не реестр periodic_tasks).

  Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
  ```

---

### Task R6.4: Фронт — `PageViewTracker` и отправка шаблона `[tdd:required]`

**Lane:** B (вторая задача полосы). **Depends:** R6.1 (импорт `PAGE_ROUTES`; коммит — после коммита R6.1). Спека §2.4, AC-1…AC-12 с AC-9a, AC-10a, AC-11a; AC-13 — К-2.

**Files:**
- Create: `frontend/src/lib/pageViews/pageViews.ts`.
- Create: `frontend/src/components/PageViewTracker.tsx`.
- Modify: `frontend/src/App.tsx` — импорт `import { PageViewTracker } from '@/components/PageViewTracker';` рядом с `UiStyleScope` (`:11`); строка `<AppShellGate><PageViewTracker /></AppShellGate>` сразу после `<UiStyleScope />` (`:166`), до `<BodyPointerEventsGuard />` (`:167`). Больше `App.tsx` не меняется.
- Create tests: `frontend/src/lib/pageViews/__tests__/pageViews.test.ts`, `frontend/src/components/__tests__/PageViewTracker.test.tsx`, `frontend/src/components/__tests__/PageViewTrackerGate.test.tsx`.
- Modify test: `frontend/src/app/components/__tests__/AppShellGate.test.tsx` — только `'PageViewTracker'` в список `inGate` (`:65`, после `'NotificationsChrome'`); прочие проверки не меняются.
- Run-only: `frontend/src/lib/telemetry.test.ts`, `frontend/src/lib/pageViews/__tests__/pageRoutes.test.ts`.
- Не трогать: `AppShellGate.tsx`, `UiStyleScope.tsx`, `hooks/useActiveProfile.ts`, `lib/auth/*`, `lib/telemetry.ts`, `api/client.ts`, `RequireAuth.tsx`, словари.

**Interfaces** (спека §2.4 п.1–3):
- `pageViews.ts` — импорты только `matchRoutes` из `react-router-dom`, `companyFromHost` из `@/lib/auth/companySwitch`, `getAccessToken` из `@/lib/auth/profileStorage`, `PAGE_ROUTES` из `./pageRoutes`; **без** `@/api/client` (AC-12):
  ```ts
  const PAGE_VIEWS_ENDPOINT = '/api/users/v1/page-views';   // единственное место литерала в src/ (AC-12)
  const DEDUP_MS = 5000;
  const ROUTE_OBJECTS = PAGE_ROUTES.map((path) => ({ path }));
  const lastSent = new Map<string, number>();
  let pendingRoute: string | null = null;

  export function pageRouteFor(pathname: string): string | null {
    const matches = matchRoutes(ROUTE_OBJECTS, pathname);
    return matches?.[0]?.route.path ?? null;
  }
  export function shouldSend(route: string, now: number): boolean {
    const last = lastSent.get(route);
    if (last !== undefined && now - last < DEDUP_MS) return false;  // пропуск окно не продлевает
    lastSent.set(route, now);
    return true;
  }
  export function sendPageView(route: string): void {
    const token = getAccessToken();
    if (!token) return;
    try {
      void fetch(PAGE_VIEWS_ENDPOINT, {
        method: 'POST',
        keepalive: true,
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ route }),
      }).catch(() => {});
    } catch {
      // фоновая статистика: ошибку никто не видит (спека §2.4 п.6)
    }
  }
  export function trackPageView(pathname: string, now = Date.now()): void {
    const route = pageRouteFor(pathname);
    if (!route) { pendingRoute = null; return; }
    if (companyFromHost(window.location.host) === null) return;
    if (!getAccessToken()) { pendingRoute = route; return; }
    if (!shouldSend(route, now)) return;          // У-3: ждущий остаётся
    pendingRoute = null;
    sendPageView(route);
  }
  export function flushPendingPageView(now = Date.now()): void {
    if (!pendingRoute || companyFromHost(window.location.host) === null || !getAccessToken()) return;
    const route = pendingRoute;
    pendingRoute = null;
    if (shouldSend(route, now)) sendPageView(route);
  }
  export function resetPageViewDedup(): void { lastSent.clear(); pendingRoute = null; }   // только для тестов
  ```
  Порядок проверок `trackPageView` — строго спеки: шаблон → компания хоста → токен → `shouldSend` → отправка. Отметка отсева — только при настоящей отправке (AC-9a). Ни одного `console.*`.
- `PageViewTracker.tsx`:
  ```tsx
  import { useEffect } from 'react';
  import { useLocation } from 'react-router-dom';
  import { useActiveProfile } from '@/hooks/useActiveProfile';
  import { flushPendingPageView, trackPageView } from '@/lib/pageViews/pageViews';

  /** Шаблон открытой страницы — на сервер (волна 6, п.4). Ничего не рисует. */
  export const PageViewTracker = () => {
    const { pathname } = useLocation();
    // Наблюдатель кэша ['profile'] без своего запроса profile/me: перерисовку
    // даёт запрос RequireAuth, когда токен появился (спека §2.4 п.2).
    const { isLoggedIn } = useActiveProfile({ enabled: false });
    useEffect(() => { trackPageView(pathname); }, [pathname]);
    useEffect(() => { if (isLoggedIn) flushPendingPageView(); }, [isLoggedIn]);
    return null;
  };
  ```

**Моки тестов** (спека, абзац перед AC-1): `vi.mock('@/lib/auth/companySwitch', () => ({ companyFromHost: vi.fn(() => 'group') }))`, `vi.mock('@/lib/auth/profileStorage', () => ({ getAccessToken: vi.fn(() => 'T') }))` — в `pageViews.test.ts` и `PageViewTracker.test.tsx`; в `PageViewTracker.test.tsx` ещё `vi.mock('@/hooks/useActiveProfile', () => ({ useActiveProfile: vi.fn(() => ({ isLoggedIn: true })) }))`. `fetch` — `vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 204 }))`; время — `vi.useFakeTimers()` + `vi.setSystemTime(0)` (кроме `PageViewTrackerGate.test.tsx` — там таймеры настоящие). Помощник `bodies()` — `fetchSpy.mock.calls.map(([, init]) => (init as RequestInit).body)`.

**Сброс моков** (все три новых тест-файла R6.4; Vitest 3.2.4). `vi.restoreAllMocks()` восстанавливает только шпионов `vi.spyOn`, `vi.clearAllMocks()` чистит только историю вызовов — `mockReturnValue(null)` у `getAccessToken` пережил бы тест и дал ложно зелёный или ложно красный соседний. Поэтому `beforeEach`:
```ts
beforeEach(() => {
  vi.resetAllMocks();                    // история и реализации; vi.fn(impl) возвращается к impl
  resetPageViewDedup();
  fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 204 }));
  vi.mocked(getAccessToken).mockReturnValue('T');          // умолчания моков — заново, явно
  vi.mocked(companyFromHost).mockReturnValue('group');
  vi.mocked(useActiveProfile).mockReturnValue({ isLoggedIn: true } as never);  // только PageViewTracker.test.tsx
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });
```
Отправки в проверках — только вызовы ручки: `fetchSpy.mock.calls.filter(([u]) => u === '/api/users/v1/page-views')`.

- [ ] **Step 1: `pageViews.test.ts` (FAIL).**
  - `describe('pageRouteFor')`: `it.each` десяти пар AC-1 (вход → шаблон); `it.each` тринадцати входов AC-2 → `null`.
  - `describe('shouldSend')`: `it('первый — да, 4999 — нет, 5000 — да')`; `it('пропуск окно не продлевает')` (0 → да, 4000 → нет, 5000 → да); `it('другой шаблон независим')` (0 A, 100 B → да); `it('A → B → A за 5 с — третье нет')` (AC-3).
  - `describe('trackPageView')`:
    - `it('ровно один fetch с адресом, keepalive, заголовками и телом-шаблоном')` — `expect(fetchSpy).toHaveBeenCalledWith('/api/users/v1/page-views', { method: 'POST', keepalive: true, headers: { 'Content-Type': 'application/json', Authorization: 'Bearer T' }, body: '{"route":"/tasks/:id"}' })` для `/tasks/42` (AC-4);
    - `it('секрет из пути не уходит')` — `/tasks/automation/shared/SeCrEt123`: `JSON.stringify(fetchSpy.mock.calls)` не содержит `SeCrEt123`, тело — `{"route":"/tasks/automation/shared/:token"}` (AC-5);
    - `it('нет токена, голый домен, шаблона нет — fetch не зовётся')` — три случая (`getAccessToken` → `null`; `companyFromHost` → `null`; `/supplier/abc`) (AC-6);
    - `it('отказ сети и ответы 401/500 — без исключений и без консоли')` — шпионы `console.error/warn/log`; `fetch` → `mockRejectedValueOnce(new TypeError('Failed to fetch'))`, затем `Response` 401 и 500; `expect(() => trackPageView(...)).not.toThrow()` на трёх разных шаблонах; `await vi.runAllTimersAsync()`; шпионы консоли не вызваны; необработанного отклонения нет (vitest падает на нём сам; дополнительно `process.on('unhandledRejection', spy)` — `spy` не вызван) (AC-7);
    - `it('отметка отсева — только при отправке')` — `/calendar` без токена, затем с токеном в ту же миллисекунду → одна отправка (AC-9a).
  - `describe('ждущий шаблон')` — пять случаев AC-10a на функциях: `/myprofile` без токена → нет `fetch`; токен появился → `flushPendingPageView()` → одна отправка `/myprofile`; повторный `flush` — новой нет; без токена `/myprofile`, затем `/calendar` → после токена уходит только `/calendar`; без токена `/myprofile`, затем `/supplier/x` → после токена отправок нет; без токена `/myprofile` → токен появился, `trackPageView('/calendar')` → `flush` — отправок больше нет; `/myprofile` отправлен в 0, в 1000 без токена он же, токен вернулся, `flush` в 1000 — отправки нет (AC-10a).
  - `describe('литерал адреса')` (скан исходников `node:fs`, приём `useHRLevelImporters.test.ts`): `it('адрес ручки — только в pageViews.ts')` — обход `src/` (`.ts`/`.tsx`, кроме `__tests__` и `*.test.*`): строка `'/api/users/v1/page-views'` встречается ровно в `lib/pageViews/pageViews.ts`; `it('pageViews.ts не импортирует общий клиент')` — в исходнике нет `@/api/client` (AC-12).

  Запуск: `cd frontend && npx vitest run src/lib/pageViews/__tests__/pageViews.test.ts` — падает.
- [ ] **Step 2: `pageViews.ts`** по Interfaces; Step 1 — зелёный.
- [ ] **Step 3: тесты трекера (FAIL).**
  - `PageViewTracker.test.tsx` — рендер `<MemoryRouter initialEntries={[...]}><PageViewTracker /><Nav /></MemoryRouter>`, где `Nav` — помощник с `useNavigate`, выставляющий `navigate` наружу (`let go: (to: string) => void`); переходы — в `act`:
    - `it('адрес с параметрами запроса и хешем — только шаблон')` — `/tasks/42?card=7#x`: тело `{"route":"/tasks/:id"}`, `JSON.stringify(fetchSpy.mock.calls)` без `42`, `card`, `#x` (AC-5);
    - `it('переходы: отсев по шаблону, ?card= не считается, через 5 с снова')` — `/tasks/123` → одна; `/tasks/456` → нет новой; `/calendar` → вторая; `/calendar?card=1` → нет; `vi.advanceTimersByTime(5000)`, `/tasks/789` → третья `/tasks/:id` (AC-8);
    - `it('StrictMode — одна отправка')` (AC-9);
    - `it('рендерит пустой узел')` — `container.innerHTML === ''` (без `Nav`) (AC-10);
    - `it('первая страница после входа уходит при появлении токена')` — `useActiveProfile` → `{ isLoggedIn: false }`, `getAccessToken` → `null`, `/myprofile` → нет `fetch`; `rerender` с `isLoggedIn: true` и токеном `'T'` → одна отправка `/myprofile`; ещё `rerender` → новых нет (AC-10a);
    - `describe('место в App.tsx')` (скан `src/App.tsx`, `node:fs`): `it('импорт и тег внутри BrowserRouter и AppShellGate, между UiStyleScope и AppRoutes')` — есть `import { PageViewTracker } from '@/components/PageViewTracker'`; индекс `<PageViewTracker />` больше индекса `<UiStyleScope />` и `<BrowserRouter`, меньше `<AppRoutes />`; последний `<AppShellGate>` до тега стоит раньше него, а ближайший после этого `<AppShellGate>` `</AppShellGate>` — позже тега (AC-11).
  - `PageViewTrackerGate.test.tsx` (AC-11a) — настоящие `AppShellGate`, `useActiveProfile`, `profileStorage`; **таймеры настоящие, не fake**: TanStack Query 5.83 уведомляет подписчиков через `setTimeout(cb, 0)` (`notifyManager.js:2`), на fake-таймерах перерисовка после `setQueryData` не придёт. `vi.mock('@/api/client', () => ({ default: { get: vi.fn(() => new Promise(() => {})) } }))`; `vi.stubGlobal('location', { host: 'group.localhost:3000', hostname: 'group.localhost', pathname: '/', search: '', hash: '', protocol: 'http:' })` (как `stubHost`, `RequireAuth.test.tsx:100-104`); рендер — `<QueryClientProvider client={qc}><MemoryRouter initialEntries={[path]}><AppShellGate><PageViewTracker /></AppShellGate></MemoryRouter></QueryClientProvider>`, `qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })`. `beforeEach` — по правилу «Сброс моков» выше: `vi.resetAllMocks()`, `resetPageViewDedup()`, `fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 204 }))`, `api.get` заново `mockImplementation(() => new Promise(() => {}))`. `afterEach` — `vi.unstubAllGlobals()`, `localStorage.clear()`, `document.cookie = 'access=; Expires=Thu, 01 Jan 1970 00:00:00 GMT; Path=/'` (У-5: **не** `clearAuthStorage()` — она отложенно шлёт `client-events`). Отправки считаются только по адресу ручки: помощник `pageViewCalls()` — `fetchSpy.mock.calls.filter(([u]) => u === '/api/users/v1/page-views')`:
    - `it('(а) с токеном — одна отправка, profile/me не запрошен')` — `localStorage.setItem('access', 'T')` до рендера, `/tasks/1` → `await waitFor(() => expect(pageViewCalls()).toHaveLength(1))`, тело `{"route":"/tasks/:id"}`; `api.get` не вызван ни с `'users/v1/profile/me'`, ни вовсе; `rerender` — то же;
    - `it('(б) без токена — ждущий уходит, когда профиль и токен появились')` — `/tasks/1` без токена → `pageViewCalls()` пуст; `act(() => { localStorage.setItem('access', 'T'); qc.setQueryData(['profile'], { id: 1, username: 'u' }); })`, затем `await waitFor(() => expect(pageViewCalls()).toHaveLength(1))`, тело `{"route":"/tasks/:id"}`; `api.get` не вызван;
    - `it('(в) /s/f/x — ни отправки, ни запроса профиля')` — с токеном на `/s/f/x`; после `await new Promise((r) => setTimeout(r, 20))` `pageViewCalls()` пуст, `api.get` не вызван. Подпись в `it`: «защита на будущее; место в воротах доказывают AC-11 и `inGate`»;
    - `it('трекер — наблюдатель: useActiveProfile({ enabled: false })')` — скан `src/components/PageViewTracker.tsx` через `node:fs` (путь от `import.meta.url`): исходник содержит `useActiveProfile({ enabled: false })` (AC-11a).
  - `AppShellGate.test.tsx` — `'PageViewTracker'` в список `inGate` (`:65`).

  Запуск: `npx vitest run src/components/__tests__/PageViewTracker.test.tsx src/components/__tests__/PageViewTrackerGate.test.tsx src/app/components/__tests__/AppShellGate.test.tsx` — падают.
- [ ] **Step 4: `PageViewTracker.tsx` и строка в `App.tsx`** по «Files» и Interfaces.
- [ ] **Step 5: PASS.** `npx vitest run src/lib/pageViews/__tests__/pageViews.test.ts src/components/__tests__/PageViewTracker.test.tsx src/components/__tests__/PageViewTrackerGate.test.tsx src/app/components/__tests__/AppShellGate.test.tsx src/lib/telemetry.test.ts src/lib/pageViews/__tests__/pageRoutes.test.ts` — зелёные (падения только из списка R6.0).
- [ ] **Step 6: tsc и eslint.** tsc — по G-9 с `<задача>` = `R6.4`, `<re>` = `lib/pageViews/|components/PageViewTracker|components/__tests__/PageViewTracker|src/App\.tsx|app/components/__tests__/AppShellGate` — у `App.tsx` и `AppShellGate.test.tsx` не больше, чем в `R6.0/tsc.txt`, у новых — ноль; `npx eslint -c eslint.ci.config.js src/lib/pageViews/pageViews.ts src/components/PageViewTracker.tsx src/App.tsx src/lib/pageViews/__tests__/pageViews.test.ts src/components/__tests__/PageViewTracker.test.tsx src/components/__tests__/PageViewTrackerGate.test.tsx src/app/components/__tests__/AppShellGate.test.tsx` — 0 ошибок, новых `react-hooks/*` нет. `npm run build` — у контроллера в К-1.
- [ ] **Step 7: Commit** (контроллер, после коммита R6.1; статус `cc:WIP`, отступление 1): файлы задачи + `Plans.md`.
  ```
  feat(ui): PageViewTracker — шаблон открытой страницы на сервер

  lib/pageViews/pageViews.ts: шаблон — matchRoutes по PAGE_ROUTES, отсев
  повтора шаблона за 5 с, fetch с keepalive и JWT мимо общего клиента, ошибки
  глушатся; шаблон без токена ждёт и уходит один раз, когда токен появится.
  PageViewTracker в своём AppShellGate после UiStyleScope — наблюдатель
  профиля без своего запроса profile/me. Наружу — только шаблон.

  Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
  ```

---

### Task R6.6: Сторожа волны — в быстрый CI (контроллер)

**Lane:** контроллер, вне полос. **Depends:** коммит R6.3 (оба теста в истории). Спека §2.6, AC-1.

**Files:** `.github/workflows/ci.yml`.

- [ ] **Step 1:** в шаге «Инварианты и наблюдаемость» (`:134-145`) в конец списка `python -m pytest -q \` дописать `apps/users/tests/test_page_routes_mirror.py \` и `apps/users/tests/test_usage_dashboard.py` (последняя строка — без `\`, предыдущая `apps/core/tests/test_digest.py` получает `\`).
- [ ] **Step 2: AC-1.** `grep -n "test_page_routes_mirror.py\|test_usage_dashboard.py" .github/workflows/ci.yml` — обе строки внутри шага; `cd backend && ../.venv/Scripts/python.exe -m pytest -q -rs apps/core/tests/test_invariants.py apps/core/tests/test_app_isolation.py apps/core/tests/test_platform_today.py apps/core/tests/test_metrics.py apps/core/tests/test_metrics_are_observed.py apps/core/tests/test_gunicorn_metrics_hooks.py apps/core/tests/test_digest.py apps/users/tests/test_page_routes_mirror.py apps/users/tests/test_usage_dashboard.py` — зелёный, в сводке `-rs` нет `SKIPPED` у двух новых файлов.
- [ ] **Step 3: Commit** (`cc:完了` в `Plans.md` перед коммитом): `.github/workflows/ci.yml` + `Plans.md`.
  ```
  ci: зеркало списка страниц и сторож дашборда использования — в быстрый CI

  test_page_routes_mirror.py и test_usage_dashboard.py — в шаге «Инварианты
  и наблюдаемость»: расхождение pageRoutes.ts с page_routes.py и сломанная
  свёртка процессов на дашборде ловятся на каждом пуше, а не ночью.

  Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
  ```

---

### Точки контроллера К-1 и К-2

**К-1 — полные проверки** (после коммитов R6.1, R6.2, R6.3, R6.4, R6.6; `git status --porcelain` — пусто или только `Plans.md`):
- [ ] `cd frontend && mkdir -p ../.superpowers/r6-snap/K-1 && npx tsc --noEmit -p tsconfig.app.json > ../.superpowers/r6-snap/K-1/tsc.txt 2>&1; grep -c "error TS" ../.superpowers/r6-snap/K-1/tsc.txt` — не больше, чем в `R6.0/tsc.txt` (ожидается 124).
- [ ] `npx vitest run` целиком — падают только тесты из списка R6.0.
- [ ] `npx eslint . -c eslint.ci.config.js` — 0 ошибок.
- [ ] `npm run build` — бюджет не превышен; `totalJS`/`totalAssets` против R6.0 (рост главного чанка ≈ литерал списка, ~5 КБ до сжатия; превышение — стоп и вопрос, спека G-14).
- [ ] `cd backend && ../.venv/Scripts/python.exe -m pytest apps/users/tests/ -q`; затем `../.venv/Scripts/python.exe -m pytest apps/access/tests/test_gate.py apps/core/tests/test_app_isolation.py apps/core/tests/test_invariants.py apps/core/tests/test_platform_today.py apps/core/tests/test_metrics.py apps/core/tests/test_metrics_are_observed.py apps/core/tests/test_periodic_tasks.py -q`; затем команда шага CI (R6.6 Step 2). Не параллельно.
- [ ] `DJANGO_SETTINGS_MODULE=htqweb.settings.test ../.venv/Scripts/python.exe manage.py makemigrations --check --dry-run` — «No changes detected».
- [ ] Из корня: `./scripts/check-monitoring-config.sh` — зелёный; `git diff --stat 36c3feb1 -- infra/logging/grafana-provisioning/` — пусто.
- [ ] Провал — задача возвращается своей полосе (G-«Коммиты»), затем повтор К-1.

**К-2 — браузер** (контроллер; спека §2.4 AC-13; стенд `docker compose -f docker-compose.test-local.yml up -d --build` — пересобираются и `backend-web`, и `backend-worker`/`backend-beat`, иначе beat не знает новую задачу; затем `./scripts/bpp-e2e-seed.sh`; пилот `hi-tech-group` — `http://group.localhost:3000`, 1280 px, DevTools → Network):
- [ ] До начала: `docker exec htqweb-local-backend-web-1 python manage.py showmigrations users` — `[X] 0006_pageviewdaily`, `[X] 0007_page_views_purge_periodic_task`.
- [ ] Вход с голого домена (`http://localhost:3000/login`) → выбор компании → поддомен, `/myprofile` → один `POST /api/users/v1/page-views`, тело `{"route":"/myprofile"}`, 204, заголовок `Authorization` есть.
- [ ] `/tasks/<id>` → `{"route":"/tasks/:id"}`; сразу (< 5 с) другая задача — запроса нет; `/calendar` — есть.
- [ ] `/bpp` → одна отправка подстраницы (`/bpp/overview` или первой доступной), `/bpp` — нет; `/bpp/budgets/<id>` → `/bpp/budgets/:id`.
- [ ] `/tasks` → одна отправка доски (`/tasks/board…`), `/tasks` — нет.
- [ ] `/tasks/automation/shared/<любой токен>` → `{"route":"/tasks/automation/shared/:token"}`; значения токена нет ни в теле, ни в консоли.
- [ ] Выйти → `/login`, `/supplier/<любой>`, `/s/f/<любой>` — запросов `page-views` нет.
- [ ] Строки в базе стенда (`psql` на хосте нет — через контейнер, Bash, в запросе одинарные кавычки): `docker exec htqweb-local-db-1 psql -U htqweb -d htqweb -c "SELECT route, company_slug, views FROM users_pageviewdaily WHERE date = (now() AT TIME ZONE 'Asia/Almaty')::date;"` — строки пилота, `company_slug = 'hi-tech-group'`.
- [ ] Через 1–2 мин — Grafana стенда `http://localhost:3002`, папка HTQWeb, «HTQWeb — Использование страниц»: в «Топ-20 по открытиям сегодня» есть `/myprofile` и `/tasks/:id`; «Неиспользуемые страницы» не пусты; переменная «Компания» содержит `hi-tech-group`. **Прекратить переходы, подождать ≥ 90 с**, затем stat «Открытий страниц сегодня» при выбранной `hi-tech-group` равен `docker exec htqweb-local-db-1 psql -U htqweb -d htqweb -c "SELECT SUM(views) FROM users_pageviewdaily WHERE company_slug = 'hi-tech-group' AND date = (now() AT TIME ZONE 'Asia/Almaty')::date;"` — а не вдвое больше.
- [ ] Итог — таблица «шаг → да / нет» в сообщении коммита R6.5. Найденное расхождение — новая редакция спеки, затем правка; молча не чинится.

---

### Task R6.5: Документация по итогам волны `[tdd:skip:docs-only]`

**Lane:** контроллер. **Depends:** R6.2, R6.3, R6.4, R6.6, К-1, К-2. Спека §2.5.

**Files:** `API.md`, `STRUCTURE.md`, `CLAUDE.md`.

- [ ] **Step 1: `API.md`**, раздел `apps.users` (`:389`), рядом с «Client-side error/event ingestion» (`:452`): `POST /api/users/v1/page-views {route}` — шаблон из белого списка (`apps/users/page_routes.py` ⇄ `frontend/src/lib/pageViews/pageRoutes.ts`, зеркало), jwt, самообслуживание `self`; без компании и с неизвестным шаблоном — 204 без записи; лимит `USERS_PAGE_VIEW_LIMIT`/мин — 429; успех — 204; таблица `users_pageviewdaily`, уборка старше 400 дней; шаг выкатки — `migrate_shared` (`users/0006`, `0007`) **строго до** нового кода, проверка `showmigrations users`.
- [ ] **Step 2: `STRUCTURE.md`**: `apps/users/page_routes.py`, `services/page_views_service.py`, `tasks.py`; `frontend/src/lib/pageViews/`, `components/PageViewTracker.tsx`; строка «Дашборды» (`:845`) — **13** и `htqweb-usage`.
- [ ] **Step 3: `CLAUDE.md`**: раздел «Observability» — `users` несёт `htqweb_page_*` с меткой `company`, поставленной самой аппкой (не веер; сторож `test_usage_dashboard.py`), недельная — нулевой сеткой по шаблонам, выражения дашборда — через `max by (company, route)`; «(12 files)» → «(13 files)». Раздел «Frontend» — одна фраза: новый защищённый маршрут или подстраница БЗО/тендера требует строки в `pageRoutes.ts` и `page_routes.py` (сторожа `pageRoutes.test.ts`, `test_page_routes_mirror.py`), переадресация — в `EXCLUDED` с причиной.
- [ ] **Step 4: AC.** Из корня: `grep -c "page-views" API.md`, `grep -c "USERS_PAGE_VIEW_LIMIT" API.md`, `grep -c "pageRoutes" STRUCTURE.md`, `grep -c "htqweb-usage" STRUCTURE.md`, `grep -c "htqweb_page_" CLAUDE.md`, `grep -c "pageRoutes.ts" CLAUDE.md` — каждый больше 0 (отдельными запусками); `grep -c "(12 files)" CLAUDE.md` — 0.
- [ ] **Step 5: Commit**: три документа + `Plans.md` (`cc:完了` у R6.4 и хеши R6.0…R6.4, R6.6; у R6.5 — `cc:完了` без хеша).
  ```
  docs: волна 6 — API.md, STRUCTURE.md и CLAUDE.md о page-views, метриках htqweb_page_* и списке шаблонов страниц

  К-2: <таблица «шаг → да / нет»>.

  Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
  ```

---

## Журнал редакций плана

**Редакция 1 (07.12)** — первая редакция по спеке ред. 4, сверена с деревом `36c3feb1`.

**Редакция 2 (07.12)** — по ревью редакции 1 (оценка 8,4, порог пройден; правки до старта разработки):
1. `PageViewTrackerGate.test.tsx` (AC-11a) — на настоящих таймерах: TanStack Query 5.83 уведомляет подписчиков через `setTimeout(cb, 0)` (`notifyManager.js:2`); в (б) после `act` — `await waitFor(...)`; отправки считаются только по адресу ручки (`fetchSpy.mock.calls.filter(([u]) => u === '/api/users/v1/page-views')`); в `beforeEach` — `resetPageViewDedup()` и шпион `fetch` заново.
2. Там же новый `it` — скан `components/PageViewTracker.tsx` через `node:fs`: исходник содержит `useActiveProfile({ enabled: false })` (AC-11a).
3. Сброс моков во всех тест-файлах R6.4 под Vitest 3.2.4: `vi.resetAllMocks()` в `beforeEach`, затем шпион `fetch` и умолчания моков заново (`restoreAllMocks` восстанавливает только `vi.spyOn`, `clearAllMocks` чистит только историю).
4. У-5: хранилище в `afterEach` чистится напрямую (`localStorage.clear()`, cookie `access` с `Expires` в прошлом), а не `clearAuthStorage()` — та отложенно шлёт `fetch('/api/users/v1/client-events')` (`profileStorage.ts:200-204`, `telemetry.ts:63-80`).
5. R6.3 стартует только после Step 7–8 R6.2 — иначе её красные тесты в дереве уронили бы прогон всего `apps/users/tests/` в Step 7 R6.2 (отступление 2, «Межполосные зависимости», шапка R6.3, DoD в `Plans.md`).
6. `Plans.md`, DoD R6.2 и R6.3: вместо «без правок» — точный объём правок (`test_users_disableable.py` — элементы `ENDPOINTS` и докстринг; `test_invariants.py` — только докстринг `:121`).
7. Гонка upsert — один общий `barrier = threading.Barrier(2, timeout=10)`.
8. К-2: `psql` на хосте нет — `docker exec htqweb-local-db-1 psql -U htqweb -d htqweb -c "…"` (Bash).
9. Tech Stack: React ^19.0.0, TanStack Query ^5.83.0, vitest ^3.2.4.

Отклонено: замечание про колонку Depends у R6.2 — Depends означает порядок старта, порядок коммита записан в DoD.
