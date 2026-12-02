# Доработки по ревью — волна 5 (меню): план реализации

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Пункты 1 и 3 дизайна.
- С любой защищённой страницы на компьютере можно вернуться в профиль или пройти по меню своего модуля — на каждом её состоянии: загрузка, ошибка, «нет данных», «не найдено», готовая страница. Правило закрепляет статический сторож маршрутов.
- Пользователь сам прячет из меню профиля пункты, которыми не пользуется, и возвращает их. Выбор хранится на сервере (`User.settings.sidebar_hidden`) и следует за пользователем; прав он не даёт и не отнимает.

**Architecture:**
- Бэкенд — только `apps.users`: новое поле тела `settings_patch` у `PATCH users/v1/profile/me`. Слияние верхнего уровня под `SELECT … FOR UPDATE`, белый список ключей (`sidebar_hidden`), проверки до любой записи, без кадровой синхронизации. Новых ручек, миграций и метрик нет.
- Фронт, п.1: двенадцать страниц и обёрток получают кнопку «Назад в профиль» или layout своего модуля на всех состояниях. Сторож `app/routing/__tests__/routeShell.test.ts` разбирает исходники компилятором `typescript` (уже прямая devDependency).
- Фронт, п.3: режим «Настроить меню» в `ProfileSidebar`. Чистые функции — в новом `components/profile/sidebarPrefs.ts`, запись — `patchProfileSettings` в `api/users.ts`.

Работа делится на две полосы исполнителей A и B с непересекающимися наборами файлов. Исполнители не коммитят: коммит на задачу делает контроллер по списку файлов задачи (G-«Коммиты»).

**Tech Stack:** Django 5.2.7 + pytest-django (Python 3.14, корневой `.venv`, Postgres `:55432`); React 18 + Vite + TanStack Query v5 + shadcn/Radix, vitest + @testing-library/react (+ `userEvent`), API компилятора `typescript` в стороже. **Новых npm- и pip-зависимостей нет** (спека G-8): контроллеру ставить в контейнер фронта стенда нечего.

**Источники и старшинство:** [дизайн](2026-11-30-review-fixes-design.md) (решения владельца 30.11, пункты 1 и 3) → [спека волны](2026-12-02-review-fixes-wave5-spec.md) (ред. 3, оценка 8,4; номера строк сверены с `sanzhar` @ `2d21f6fa`) → этот план. Поведение и критерии приёмки — из спеки дословно. Где план кратко пересказывает правило, действует текст спеки; ссылка «спека §2.2 п.7» ведёт туда.

Пути проверены по дереву `2d21f6fa`: все изменяемые и «гоняемые» файлы существуют. Новые помечены «новый». Каталога `frontend/src/app/routing/__tests__/` ещё нет — его создаёт R5.2a. Каталог `.superpowers/` — в `.gitignore`.

**Отступления от спеки (три).** В этих трёх местах главнее план, а не спека. Других отступлений нет; уточнения У-1…У-3 правил спеки не отменяют.

**1. R5.2 разделена на три задачи, одна из них — в полосе A.** Спека держит п.1 одной задачей R5.2 полосы B. Тогда B (сторож XL + восемь страниц L + четыре обёртки M) была бы почти вдвое тяжелее A (бэкенд M + сайдбар L). План делит R5.2 по файлам, без единого общего:
- **R5.2a — сторож маршрутов (B)**: `routeShell.test.ts`, спека §2.2 п.7, AC-1…AC-7;
- **R5.2b — восемь страниц вне модулей и `/hr/logs` (B)**: `MyEmployeeCard`, `HRLogs`, `ConferenceSessionDetail`, `AdminUsers`, `AdminChats`, `AdminContacts`, `AdminInfrastructure`, `Settings` и `PageBackToProfileStates.test.tsx`; спека §2.2 п.1–4 (кроме «Файлов отдела»), AC-8…AC-13, AC-18;
- **R5.2c — обёртки и заглушки (A)**: `DepartmentFiles`, `TasksTablePage`, `TaskDetailRouter`, `RequireAuth` и их тесты; спека §2.2 п.4 (только «Файлы отдела»), п.5, п.6, AC-14…AC-17.

Браузерный обход AC-19 — общий для всех трёх, его делает контроллер в К-2. Правило спеки «двенадцать страниц — только у R5.2» читается как «только у R5.2b/R5.2c». Файлы R5.2c полоса A ни с одной своей задачей не делит: `RequireAuth.tsx` R5.3 только сканирует на отсутствие строки (спека §2.3 AC-15), а не правит. Словарей R5.2c не правит, как и R5.2 в спеке.

**2. Сторож R5.2a пишется первым, а коммитится последним из трёх.** На дереве `2d21f6fa` сторож обязан падать ровно на пробелах из таблицы спеки §2.2 «Сейчас»:
- правило «адрес модуля» (AC-1) — `/hr/logs`, `/tasks/list`, `/tasks/:id`;
- правило «оболочка вне модулей» (AC-1) — `/employee/me`, `/conference/history/:sessionId` (кнопки нет ни в одном состоянии; маршрут карточки встречи записан в `routeDefinitions.ts` на несколько строк);
- правило «шапка — с кнопкой» (AC-4) — шесть файлов.

Этот красный прогон — TDD-«красное» для статических правил и заодно последняя сверка спеки с деревом: нашёлся пробел, которого нет в таблице, — стоп, новая редакция спеки (спека AC-19). Полоса B начинает с R5.2a (шаги 1–6), затем делает R5.2b, а зелёный прогон R5.2a (шаг 7) идёт, когда в дереве лежат и R5.2b, и R5.2c. Контроллер коммитит R5.2a только после коммитов R5.2b и R5.2c: иначе в истории был бы коммит с красным тестом.

**Красный прогон и полоса A не гоняются наперегонки.** Результат сторожа зависит от двух исходников R5.2c: после правки `TasksTablePage.tsx` и `TaskDetailRouter.tsx` из правила «адрес модуля» уходят `/tasks/list` и `/tasks/:id`. Поэтому:
- полоса A идёт в порядке R5.1 → R5.3 → R5.2c, и R5.2c Step 2 (правка исходников) начинается только после точки контроллера **К-0**;
- К-0 — контроллер получил от полосы B вывод красного прогона (R5.2a Step 4) и сверил его со списком выше;
- R5.2a Step 4 начинается с предусловия: `git diff --quiet HEAD -- <два исходника R5.2c и восемь страниц R5.2b>` проходит, то есть эти файлы не тронуты. Не проходит — стоп и сообщение контроллеру, сверку не вести;
- R5.2c Step 1 (только тест-файлы) можно делать и до К-0: сторож тест-файлов не читает.

Порядок A с R5.2c последней ничего не стоит: R5.1 и R5.3 дольше, чем шаги 1–4 R5.2a, и К-0 к тому времени будет пройдена. Не пройдена — A ждёт К-0, а не начинает правку раньше.

**3. `cc:完了` у задач с проверкой в браузере — после К-2.** Спека ставит браузерные AC (§2.2 AC-19, §2.3 AC-18) в DoD R5.2 и R5.3. Смотреть их осмысленно только на закоммиченном коде обеих полос: стенд с Vite HMR показывает всё рабочее дерево. Поэтому R5.2a, R5.2b, R5.2c и R5.3 коммитятся со статусом `cc:WIP`; `cc:完了` контроллер ставит после К-2 в коммите R5.4 и туда же дописывает хеши R5.0…R5.3. У R5.1 браузерной проверки нет — `cc:完了` в `Plans.md` перед её коммитом, без хеша.

**Уточнения (не отступления):**
- **У-1 (к спеке §2.1 п.3).** Шаблон id на сервере проверяется `re.fullmatch`, а не `re.match`: питоновский `$` совпадает и перед завершающим `\n`, и `"calendar\n"` прошёл бы `^…$`. Строка шаблона та же, что в спеке и в `MENU_ITEM_ID.source` на фронте. В AC-6 добавлен случай `"a\n"` → 400.
- **У-2 (к спеке §2.2 AC-13, §2.3).** `PageBackToProfileStates.test.tsx` мокает `@/components/profile/ProfileSidebar`. `Settings.tsx` рисует сайдбар, а его параллельно меняет R5.3 в полосе A: без мока исход теста R5.2b зависел бы от чужого незакоммиченного файла (`useActiveProfile`, новая кнопка, новые запросы). Предмет AC-13 — оболочка состояний, а не сайдбар.
- **У-3 (проверки сверх спеки).** Имена тестов, проверка ошибок tsc по путям задачи вместе с её новыми тест-файлами (у новых — ноль), снимок вывода tsc в корневом `.superpowers/r5-snap/<задача>/tsc.txt` (G-9), точки К-0, К-1 и К-2.
- **У-4 (как тесты ищут текст).** Для R5.2b, R5.2c и R5.3. i18n в тестах поднят глобально с **настоящим** русским словарём: `src/test/setup.ts` импортирует `public/locales/ru/translation.json`. Комментарий в `renderWithProviders.tsx:14-16` про «пустые ресурсы» устарел. Поэтому `t(key, 'по умолчанию')` рисует:
  - перевод из `ru/translation.json`, если ключ там есть, — даже когда значение по умолчанию другое;
  - значение по умолчанию, если ключа в словаре нет;
  - сам ключ, если нет ни того, ни другого.

  Тест ищет **отрисованный текст**, а не ключ. Тексты, на которые опираются тесты волны, сверены по словарю на `2d21f6fa` — таблица в R5.2b. Исключение — `RequireAuth.test.tsx`: там `useTranslation` замокан как `t: (key) => key` (`:55-58`), и везде рисуется ключ. Ссылка «Назад в профиль» там называется `common.backToProfile`, кнопка повтора — `common.retry`.

---

## Полосы исполнителей

Worktree нет, дерево общее, поэтому полосы разведены **по файлам**: ни один файл (код, тест, словарь, документ) не правится обеими полосами, и внутри полосы ни один файл не правят две задачи. Снимков общих файлов (как в волнах 3–4) в этой волне поэтому нет. `Plans.md` не правит ни одна полоса — его ведёт контроллер. Тест-файлы «run» (гоняются без правок) правкой не считаются.

| Полоса | Задачи (порядок исполнения) | Размер | Почему так |
|---|---|---|---|
| **A** | R5.1 → R5.3 → R5.2c | M + L + M | Весь бэкенд и весь pytest (R5.1, спека G-10) и весь п.3. R5.3 — после R5.1: запись идёт по контракту `settings_patch` (спека, строка 18). R5.2c — последней: правка её исходников меняет результат красного прогона R5.2a и ждёт К-0 (отступление 2). Словари правит только R5.3 |
| **B** | R5.2a (шаги 1–6) → R5.2b → R5.2a (шаг 7) | L + L | Весь п.1, кроме R5.2c. pytest не запускает, словарей не правит (спека, строка 16) |

**Межполосные зависимости и точки контроллера:**
- **К-0** — после R5.2a Step 4. Полоса B присылает вывод красного прогона, контроллер сверяет его со списком отступления 2. Совпал — контроллер сообщает полосе A «К-0 пройдена», и с этого момента разрешён R5.2c Step 2. Не совпал — волна стоит до новой редакции спеки.
- R5.2a, шаг 7 (зелёный прогон сторожа) — когда в дереве лежат R5.2b (B) и R5.2c (A). Коммит R5.2a — после коммитов R5.2b и R5.2c (отступление 2).
- R5.3 начинается после коммита R5.1 (спека, строка 18).
- **К-1** — коммиты R5.1…R5.3 сделаны. Контроллер гоняет полные проверки на дереве без незакоммиченных правок (G-«Коммиты»).
- **К-2** — браузер: спека §2.2 AC-19, §2.3 AC-18, на закоммиченном дереве после К-1.
- R5.4 (документация) — после К-2, последней. Её делает контроллер или полоса, закончившая первой; файлы `API.md`, `STRUCTURE.md`, `CLAUDE.md` не правит ни одна другая задача.

**Файлы полосы A** (правка или создание; «run» — гоняется без правок), в порядке исполнения:
- R5.1: `backend/apps/users/services/profile_service.py`, `backend/apps/users/views.py`, `backend/apps/users/tests/test_profile_settings_patch.py` (новый); run — `apps/users/tests/test_profile_api.py`, `test_interface_apply_profile_fields.py`, `test_profile_field_limits.py`, `test_contract_parity.py`, `test_module_gate.py`, `apps/access/tests/test_gate.py`, `apps/core/tests/test_app_isolation.py`.
- R5.2c: `frontend/src/pages/DepartmentFiles.tsx`, `frontend/src/features/tasks/board/TasksTablePage.tsx`, `frontend/src/components/tasks/TaskDetailRouter.tsx`, `frontend/src/components/RequireAuth.tsx`; тесты — `frontend/src/pages/__tests__/DepartmentFiles.test.tsx` (новый `it`), `frontend/src/features/tasks/board/__tests__/TasksTablePage.test.tsx` (новый `it` и новый `vi.mock` для `TasksLayout`), `frontend/src/components/RequireAuth.test.tsx` (новый `it`), `frontend/src/components/tasks/__tests__/TaskDetailRouter.test.tsx` (новый); run — `src/app/routing/routeDefinitions.test.ts`, `src/app/routing/__tests__/routeShell.test.ts` (файл полосы B, только запуск).
- R5.3: `frontend/src/components/profile/sidebarPrefs.ts` (новый), `frontend/src/components/profile/ProfileSidebar.tsx`, `frontend/src/api/users.ts`, `frontend/src/types/userProfile.ts`, `frontend/public/locales/ru/translation.json`, `frontend/public/locales/en/translation.json`; тесты — `frontend/src/components/profile/__tests__/sidebarPrefs.test.ts` (новый), `frontend/src/components/profile/__tests__/ProfileSidebarCustomize.test.tsx` (новый); run — `components/profile/__tests__/ProfileSidebar.test.tsx`, `src/lib/i18n/__tests__/translationKeys.test.ts`, `src/components/__tests__/RadixLayerStack.test.tsx`.

**Файлы полосы B:**
- R5.2a: `frontend/src/app/routing/__tests__/routeShell.test.ts` (новый); run — `src/app/routing/routeDefinitions.test.ts`.
- R5.2b: `frontend/src/pages/MyEmployeeCard.tsx`, `frontend/src/pages/hr/HRLogs.tsx`, `frontend/src/pages/conference/ConferenceSessionDetail.tsx`, `frontend/src/pages/AdminUsers.tsx`, `frontend/src/pages/AdminChats.tsx`, `frontend/src/pages/AdminContacts.tsx`, `frontend/src/pages/AdminInfrastructure.tsx`, `frontend/src/pages/Settings.tsx`; тест — `frontend/src/pages/__tests__/PageBackToProfileStates.test.tsx` (новый); run — `src/pages/__tests__/NoAccessNotFound.test.tsx`, `src/pages/conference/__tests__/ConferenceHistory.test.tsx`, `src/pages/conference/__tests__/ParticipantsSummary.test.tsx` (импортирует `ParticipantsSummary` из `ConferenceSessionDetail.tsx`), `src/components/contracts/FrozenNotice.test.tsx`, `src/features/payroll/__tests__/PayrollPage.test.tsx`.

**Документация (R5.4):** `API.md`, `STRUCTURE.md`, `CLAUDE.md`.

Пересечений между полосами нет. Сверено по спискам:
- `Settings.tsx` — только R5.2b; `ProfileSidebar.tsx` — только R5.3. `Settings.tsx` рисует сайдбар без правки пропсов, тест R5.2b сайдбар мокает (У-2).
- `MyProfile.tsx`, `pages/NoAccess.tsx`, `pages/noAccessSections.ts`, `components/BackToProfile.tsx`, восемь layout, `app/routing/routeDefinitions.ts`, `app/routing/lazyPages.ts` не правит никто: сторож R5.2a их только читает.
- `RequireAuth.tsx` и `RequireAuth.test.tsx` правит только R5.2c; R5.3 сканирует `RequireAuth.tsx` (AC-15, строка `sidebar_hidden` не встречается) — чтение, а не правка.
- Словари правит только R5.3. Но **читают их все тесты обеих полос**: `src/test/setup.ts` импортирует `ru/translation.json` (У-4). Поэтому:
  - R5.3 правит каждый словарь одной операцией записи (один `Edit` на файл), и JSON валиден после каждого сохранения;
  - R5.3 только **добавляет** ключи `profile.sidebar.customize.*` и не меняет существующих. Тексты, на которые опираются тесты R5.2b и R5.2c, от неё не зависят;
  - тесты R5.2b и R5.2c новых ключей не используют;
  - прогон полосы B, упавший в `setup.ts` на разборе JSON, — не дефект своей задачи. Повторить через минуту; повторился — сообщить контроллеру.
- `src/app/routing/__tests__/routeShell.test.ts` создаёт только R5.2a. R5.2b и R5.2c его только запускают.

**Статический импорт файлов другой задачи.** Урок волны 2: коммит задачи не должен статически зависеть от незакоммиченного файла другой задачи. Проверено:
- R5.2a ничего не импортирует из файлов R5.2b/R5.2c. Сторож читает их через `node:fs` и поэтому коммитится последним (отступление 2); импортирует только неизменяемые `routeDefinitions.ts` и `lazyPages.ts`.
- R5.2b, R5.2c и R5.3 импортируют только файлы, которые в волне не меняются (`TasksLayout`, `HRLayout`, `BackToProfile`, `Header`, `useActiveProfile`, `profileStorage`, `components/ui/switch.tsx`, `lib/apiError`). Связь `Settings.tsx` → `ProfileSidebar.tsx` была и раньше; пропсы сайдбара не меняются.
- R5.3 расширяет тип `UserProfile.settings` необязательным полем и добавляет функцию в `api/users.ts` — ни один потребитель вне задачи сломаться от этого не может.

---

## Global Constraints

Полный текст — спека §1 (G-1…G-17); здесь — то, что исполнитель проверяет сам.

- **G-1 Вид.** `/bpp`, `/tender`, `/supplier`, `/signoff`, `/contracts` не меняются: `BppLayout`, `TenderLayout`, `SignoffShell`, `ContractsShell` только читает сторож. Kit (`components/ui/*`) и `BackToProfile` не меняются. `NoAccess` не меняется; `RequireAuth` получает только кнопку.
- **G-2 Изоляция.** R5.1 правит только `apps.users`; кадровая синхронизация — прежним `_notify_hr_identity_changed`. Новых ручек нет: `PATCH profile/me` уже в реестре самообслуживания (`apps/access/self_service.py:189-191`).
- **G-3, G-4.** Миграций, метрик и новых ключей `localStorage` нет. Понадобились — стоп и вопрос.
- **G-6 Подмены.** Новых подмен нет. `readHidden` проверяет тип входа (как `?? []`), это не подмена.
- **G-7 Тексты.** `t('ключ', 'русский текст по умолчанию')`. Словари правит только R5.3 (`profile.sidebar.customize.*`). Понадобился ключ в R5.2a/b/c — стоп и вопрос: словари стали бы общим файлом полос.
- **G-8 Зависимости.** Новых npm- и pip-пакетов нет. Переключатель — kit `components/ui/switch.tsx`, иконка — `lucide-react` `Settings2`, разбор исходников — `import ts from 'typescript'` (devDependency `frontend/package.json:114`). Пакеты Radix не ставятся (`RadixLayerStack.test.tsx` зелёный).
- **G-9 tsc.** `cd frontend && npx tsc --noEmit -p tsconfig.app.json` (не `tsconfig.json`). База на `2d21f6fa` — **124 ошибки**.

  **Все снимки — в корневом `.superpowers/r5-snap/`.** Из `frontend/` это `../.superpowers/r5-snap/…`; `frontend/.superpowers` не используется. Каталог задачи создаёт тот, кто первым в него пишет (`mkdir -p`). R5.0 перезамеряет базу и сохраняет полный вывод в `../.superpowers/r5-snap/R5.0/tsc.txt`.

  Исполнитель сверяет **по путям своей задачи, включая её новые тест-файлы** (шаблон `<re>` дан в шаге tsc каждой задачи):
  ```bash
  cd frontend && mkdir -p ../.superpowers/r5-snap/<задача>
  npx tsc --noEmit -p tsconfig.app.json > ../.superpowers/r5-snap/<задача>/tsc.txt 2>&1
  grep -E '<re>' ../.superpowers/r5-snap/R5.0/tsc.txt | wc -l      # было
  grep -E '<re>' ../.superpowers/r5-snap/<задача>/tsc.txt | wc -l  # стало: не больше
  grep -E '<re>' ../.superpowers/r5-snap/<задача>/tsc.txt          # глазами: ни одной строки у новых файлов
  ```
  У изменённых файлов ошибок не больше, чем в выводе R5.0; у новых — ноль. Полное число сверять с базой нельзя, пока в дереве лежат незакоммиченные правки другой полосы; полное число ≤ 124 проверяет контроллер в К-1.
- **G-10 pytest.** Только полоса A и контроллер: `cd backend && ../.venv/Scripts/python.exe -m pytest <файлы> -q`, Postgres `:55432` (`docker compose -f docker-compose.test-local.yml up -d db`; Docker Desktop запущен — дождаться `docker info`). Два pytest одновременно не запускать.
- **G-11 Git.** Ветки, worktree, `git add/commit/stash/reset/checkout` — нельзя; коммитит контроллер. Сообщение коммита оканчивается `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- **G-12 Известные падения vitest** — ровно те, что замерил R5.0 (список в его коммите). Любое другое падение — своё. Файлы из `frontend/ci-known-failures.txt` волна не трогает.
- **G-13 Проверки в общем дереве.** vitest — **поимённо по тест-файлам задачи** (списки «Files»), не каталогом. tsc (G-9) и eslint (G-14) — по файлам задачи. Полные tsc, vitest, eslint, `npm run build` и pytest — у контроллера в К-1.
- **G-14 eslint.** `cd frontend && npx eslint -c eslint.ci.config.js <файлы задачи, включая тест-файлы>` — 0 ошибок, новых предупреждений `react-hooks/*` в своём коде нет.
- **G-15 Телефон.** `keepOnPhone` — только на экранах без `Header`: загрузка «Файлов отдела» и «Права не загрузились» (R5.2c). Больше нигде.
- **G-16 Права.** Литерал `sidebar_hidden` — только в `sidebarPrefs.ts` и `types/userProfile.ts`; гейт, шапка, нижнее меню, поиск его не читают (сторож R5.3 AC-15).
- **G-17 Оболочка.** Страница с адресом модуля — внутри layout своего модуля на **каждом** `return`; вне модулей — `BackToProfile` вверху; исключения — только `ROUTE_SHELL_EXEMPT` с причиной.
- **G-«Коммиты».** Коммит задачи контроллер собирает строго по её списку «Files» плюс `Plans.md` (`git add <пути>`, не `-A`), как только DoD задачи пройден, — с учётом порядка: R5.2a — после R5.2b и R5.2c, R5.3 — после R5.1. Задачи не делят файлов, поэтому снимков нет: в коммит идёт файл из рабочего дерева. Статусы — `cc:TODO` → `cc:WIP` (старт) → `cc:完了` (у R5.1 — перед коммитом; у R5.2a/b/c и R5.3 — после К-2, отступление 3). Найден дефект в К-1 или К-2 — задача возвращается своей полосе: исправление только в её файлах, отдельный коммит `fix(<область>): …`, повтор К-1 (и К-2, если дефект браузерный).
- **Проверки в браузере** (скриншоты, ширины окна) делает **контроллер** в К-2. Исполнитель их не делает; шаги помечены «(контроллер)».

## Review Focus

Полный список — спека §4. Каждый пункт закреплён тестом:

1. **Маршрут → оболочка** (R5.2a, AC-1…AC-7). Адрес модуля с одним `BackToProfile` — отказ (класс `/hr/logs`), тот же файл вне модулей — проходит; `/manage/projects` — точный путь; раздел-layout `/bpp/*`, `/tender/*`; диспетчеры вместе с целевыми страницами, карта, разошедшаяся с импортами, — отказ; `flatMap`, записи `lazyPages` на несколько строк и с `.then(...)`, `@/` и расширения; переадресация при `<id>` в JSDoc и дженериках; теги в комментариях и строках не засчитываются; кнопка в чужой ветке `?:`/`&&`/`||`/`??` не засчитывается; исключение на несуществующий путь — отказ.
2. **Состояния страницы** (R5.2b AC-8…AC-13, R5.2c AC-14…AC-17). Загрузка, ошибка (403 и 500 у `AdminContacts`), «нет данных», «не найдено», готовая; «открыт чат» у `AdminChats` — ровно одна кнопка в обоих состояниях. Шапка замокана (`data-testid="page-header"`), иначе её `common.back` ломает проверку «своей кнопки «Назад» нет».
3. **Порядок в восьми layout** (R5.2a AC-5). Точные пути, ровно два `Header` в `TasksLayout`, кнопка раньше `h1`/`h2`/`nav`/`aside`/`SectionNav`/`SectionRibbon`/`{mobileNav}`.
4. **Телефон** (R5.2c AC-14, AC-17; К-2). `keepOnPhone` только на двух экранах без шапки.
5. **Слияние настроек** (R5.1 AC-1…AC-15). Границы 200/201 и 64/65, шаблон id (с `"a\n"`, У-1), `null`/`[]`, неизвестный ключ, `settings` + `settings_patch` по наличию ключей, `{}` и `""`, устаревший снимок, `FOR UPDATE` раньше `UPDATE`, патч без изменений без записи, `updated_at` в базе и в ответе, синхронизация кадров только при правке идентичности, учётка пропала — 404 без записи.
6. **Режим «Настроить меню»** (R5.3 AC-1…AC-14, AC-6a, AC-17). Черновик, «Сбросить» (с недоступными id), «Отмена», «Готово» без изменений (множества, мусор), ошибка записи, нескрываемые пункты, `availableIds` до поиска, поиск не теряет черновик, раздел со всеми скрытыми, первый кадр из кэша, зеркало шаблона id.
7. **Независимость прав** (R5.3 AC-15; К-2). Литерал ключа — в двух файлах; скрытая страница открывается по адресу.
8. **Общее дерево** — полосы не делят файлов, тест R5.2b не зависит от сайдбара R5.3 (У-2), словари R5.3 только добавляет и пишет одной операцией, красный прогон сторожа идёт на нетронутых исходниках (предусловие Step 4 и К-0), сторож коммитится последним (отступление 2).

---

### Task R5.0: Базовая линия и фаза R5 (контроллер)

**Lane:** контроллер. **Depends:** —. Спека, таблица Phase R5, строка R5.0.

- [ ] **Step 1: tsc.** `cd frontend && mkdir -p ../.superpowers/r5-snap/R5.0 && npx tsc --noEmit -p tsconfig.app.json > ../.superpowers/r5-snap/R5.0/tsc.txt 2>&1; grep -c "error TS" ../.superpowers/r5-snap/R5.0/tsc.txt` — ожидается 124. Вывод — база сверки по путям (G-9).
- [ ] **Step 2: vitest.** `npx vitest run` целиком — поимённый список падающих тестов (записывается то, что есть).
- [ ] **Step 3: eslint.** `npx eslint . -c eslint.ci.config.js` — 0 ошибок.
- [ ] **Step 4: сборка.** `npm run build` — бюджет (`scripts/check-bundle-size.mjs`) не превышен; записать `totalJS` и `totalAssets`.
- [ ] **Step 5: Commit** (отдельный, первый в волне, до старта полос): `Plans.md` (фаза R5 уже внесена планировщиком; контроллер дописывает числа базы в строку R5.0), `docs/plans/2026-12-02-review-fixes-wave5-spec.md`, `docs/plans/2026-12-02-review-fixes-wave5-plan.md`.
  ```
  docs(plans): волна 5 доработок по ревью — спека, план, фаза R5

  База: tsc <N> ошибок; vitest — падают: <список или «нет»>; eslint 0;
  build ok, totalJS <X> КБ, totalAssets <Y> КБ.

  Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
  ```

---

### Task R5.1: `settings_patch` у `PATCH users/v1/profile/me` (п.3, бэкенд) `[tdd:required]`

**Lane:** A (первая задача полосы; весь pytest волны). **Depends:** R5.0. Спека §2.1, AC-1…AC-15.

**Files:**
- Modify: `backend/apps/users/services/profile_service.py` — `InvalidSettingsPatch`, `MENU_ITEM_ID_PATTERN`, `SIDEBAR_HIDDEN_MAX`, `SETTINGS_PATCH_KEYS`, `parse_settings_patch`, `merge_settings`. `apply_profile_fields` и `build_response` не меняются.
- Modify: `backend/apps/users/views.py` — `_update_profile` (`:234-321`): разбор `settings_patch`, взаимоисключение, транзакция, 404. `_get_profile_user`, `_parse_multipart_patch`, `_notify_hr_identity_changed` не меняются.
- Create test: `backend/apps/users/tests/test_profile_settings_patch.py`.
- Run-only: `apps/users/tests/test_profile_api.py`, `apps/users/tests/test_interface_apply_profile_fields.py`, `apps/users/tests/test_profile_field_limits.py`, `apps/users/tests/test_contract_parity.py`, `apps/users/tests/test_module_gate.py`, `apps/access/tests/test_gate.py`, `apps/core/tests/test_app_isolation.py`.

**Interfaces** (`profile_service`):
- `class InvalidSettingsPatch(Exception)` — текст исключения и есть тело ответа 400.
- `MENU_ITEM_ID_PATTERN = r"^[a-z0-9][a-z0-9-]{0,63}$"`, проверка — `re.fullmatch(MENU_ITEM_ID_PATTERN, value)` (У-1); `SIDEBAR_HIDDEN_MAX = 200`.
- `_clean_sidebar_hidden(value: object) -> list[str] | None` — `None` или `[]` → `None` («удалить ключ»); иначе `list`, каждый элемент — `str` по шаблону; повторы убираются с сохранением порядка первого вхождения; после этого `len ≤ 200`. Нарушение — `InvalidSettingsPatch("settings_patch.sidebar_hidden must be a list of menu item ids")`.
- `SETTINGS_PATCH_KEYS: dict[str, Callable[[object], object | None]] = {"sidebar_hidden": _clean_sidebar_hidden}`.
- `parse_settings_patch(text: str) -> dict[str, object | None]` — чистая, без БД. `""` → `{}`; иначе `json.loads` (ошибка → `"settings_patch must be valid JSON"`; строка из пробелов тоже сюда); не `dict` → `"settings_patch must be a JSON object"`; ключ не из `SETTINGS_PATCH_KEYS` → `"settings_patch: unknown key"` (без эха ключа); значения — через проверку ключа. Возвращает ключ → чистое значение (`None` = удалить).
- `merge_settings(user_id: int, patch: dict[str, object | None]) -> dict` — только внутри открытой транзакции: `user = User.objects.select_for_update().get(pk=user_id)` (`DoesNotExist` пробрасывается), `merged = dict(user.settings or {})`, для каждого ключа `None` → `merged.pop(key, None)`, иначе `merged[key] = value`. `merged == (user.settings or {})` → вернуть без записи; иначе `user.settings = merged; user.save(update_fields=["settings", "updated_at"])`. Возвращает `merged`.

**Порядок во вьюхе** (спека §2.1 п.6; load-bearing — переносится как есть):
```python
user = _get_profile_user(request)          # 1. нет строки — 404, как сейчас
...
has_settings = post_data.get("settings") is not None
patch_text = post_data.get("settings_patch")
if has_settings and patch_text is not None:          # 2. до любой записи
    return json_error("settings and settings_patch are mutually exclusive", 400)
try:
    patch = profile_service.parse_settings_patch(patch_text) if patch_text is not None else {}
    changes = profile_service.apply_profile_fields(...)  # как сейчас
except (profile_service.InvalidSettingsPatch,
        profile_service.InvalidSettingsJSON, profile_service.FieldTooLong) as exc:
    return json_error(str(exc), 400)
update_fields = set(changes)
# 3. аватар — как сейчас, ДО транзакции (сетевой вызов под блокировкой не держим)
if update_fields or patch:
    try:
        with transaction.atomic():                     # 4. одна транзакция
            if patch:
                profile_service.merge_settings(user.id, patch)  # блокировка первой
            if update_fields:
                update_fields.add("updated_at")
                user.save(update_fields=list(update_fields))
            if patch:
                user.refresh_from_db(fields=["settings", "updated_at"])
    except User.DoesNotExist:                          # 5. откат целиком
        return json_error("User not found", 404)
if update_fields:                                      # 6. вне транзакции, как сейчас
    _notify_hr_identity_changed(user.id)
return profile_service.build_response(user)
```
Столбец `settings` в `update_fields` вьюхи при патче не попадает: при `settings_patch` поле `settings` отсутствует (иначе 400 на шаге 2), поэтому `apply_profile_fields` его не меняет. Синхронизация кадров зовётся только при `update_fields` — один `settings_patch` её не зовёт (п.7).

- [ ] **Step 1:** `docker info` проходит (Docker Desktop поднимается не сразу — дождаться); `docker compose -f docker-compose.test-local.yml up -d db` (Postgres `:55432`).
- [ ] **Step 2: `test_profile_settings_patch.py`.** Помощники — как в `test_profile_api.py`: фикстура `active_user`, `_access_token`, `_patch_multipart` (импортом из `.test_profile_api` или копией в файле). Ручке заголовок компании и роль не нужны (самообслуживание). Перечитывание из базы — `User.objects.get(pk=…)`. Тесты:
  - `test_patch_merges_top_level_keeps_other_keys` — база `{"theme": "dark", "secondary_email": "a@b.kz"}`, патч `{"sidebar_hidden": ["calendar", "files"]}` → 200; в базе и в `response.json()["settings"]` все три ключа, `sidebar_hidden == ["calendar", "files"]` (AC-1).
  - `test_null_and_empty_list_remove_key` (`@pytest.mark.parametrize("value", [None, []])`) — ключ удалён в базе и в ответе, `theme` на месте (AC-2).
  - `test_removing_absent_key_writes_nothing` — `{"sidebar_hidden": null}` при отсутствующем ключе → 200, `updated_at` в базе прежний (AC-2).
  - `test_merge_reads_database_not_stale_snapshot` — `monkeypatch.setattr(views, "_get_profile_user", …)` отдаёт экземпляр той же строки с `settings = {}`; в базе `{"theme": "dark"}` → после патча база `{"theme": "dark", "sidebar_hidden": [...]}` и ответ тот же (AC-3, AC-12).
  - `test_select_for_update_precedes_update` — под `CaptureQueriesContext(connection)` запрос `settings_patch` + `display_name`: есть SQL с `FOR UPDATE` по `"users_user"`, его индекс меньше индекса первого `UPDATE "users_user"` (AC-4).
  - `test_no_for_update_without_patch` — только `display_name` → ни одного `FOR UPDATE` (AC-4).
  - `test_unknown_key_rejected` (parametrize `{"theme": "x"}`, `{"sidebar_hidden": [], "x": 1}`) → 400, тело `{"detail": "settings_patch: unknown key"}`, `settings` в базе прежний (AC-5).
  - `test_invalid_sidebar_hidden_rejected` (parametrize: `"calendar"`, `5`, `{}`, `[1]`, `[None]`, `["Calendar"]`, `[""]`, `["-x"]`, `["a_b"]`, `["кал"]`, `["a" * 65]`, 201 разный id, `["a\n"]` — У-1) → 400 с текстом п.3, база прежняя (AC-6).
  - `test_valid_sidebar_hidden_boundaries` (parametrize: `["a" * 64]`, `["0-a"]`, ровно 200 разных id) → 200, в базе ровно это (AC-6).
  - `test_duplicates_removed_keeping_first_order` — `["a", "b", "a", "c", "b"]` → `["a", "b", "c"]`; 250 элементов из 200 разных → 200 (AC-7).
  - `test_invalid_patch_payload_rejected` (parametrize `"{oops"`, `"   "` → `settings_patch must be valid JSON`; `"[]"`, `"\"x\""`, `"5"` → `settings_patch must be a JSON object`) → 400, база прежняя (AC-8).
  - `test_empty_patch_writes_nothing` (parametrize `"{}"`, `""`) → 200, `settings` и `updated_at` в базе прежние (AC-8).
  - `test_settings_and_patch_mutually_exclusive` (parametrize пар `("{\"a\": 1}", "{\"sidebar_hidden\": []}")`, `("", "{}")`) плюс `display_name` → 400 `settings and settings_patch are mutually exclusive`; ни `settings`, ни `display_name` в базе не изменились (AC-9).
  - `test_patch_with_phone_applies_both` → ответ несёт новый `phone` и слитые `settings`, база — то же (AC-10).
  - `test_hr_sync_only_for_identity_fields` — `monkeypatch.setattr("apps.hr.interface.notice_user_profile_changed", counter)` (вьюха импортирует модуль внутри функции, поэтому подмена атрибута работает): один патч — 0 вызовов; патч + `display_name` — 1; полная замена `settings` — 1 (AC-11).
  - `test_updated_at_in_database_and_response` — патч с изменением: в базе `updated_at` новее прежнего, `response.json()["updated_at"]` равен базе (в формате `build_response`); патч, совпавший с базой, — прежнее значение и в базе, и в ответе; патч + `phone` — ответ равен базе (AC-12).
  - `test_parse_settings_patch_is_pure` (`@pytest.mark.django_db`) — на всех отказных входах AC-5, AC-6, AC-8 `pytest.raises(profile_service.InvalidSettingsPatch)` внутри `django_assert_num_queries(0)` (AC-13).
  - `test_user_vanished_before_lock_returns_404` — `_get_profile_user` подменён: отдаёт несохранённый `User(pk=<max pk + 1000>, …)` с полями живого пользователя; патч + `display_name` → 404 `{"detail": "User not found"}`; `User.objects.count()` и поля живого пользователя прежние; счётчик синхронизации — 0 (AC-15).
- [ ] **Step 3: FAIL.** `cd backend && ../.venv/Scripts/python.exe -m pytest apps/users/tests/test_profile_settings_patch.py -q` — падают (поля нет).
- [ ] **Step 4: Реализация** по Interfaces и «Порядку во вьюхе». Импорты — по файлам:
  - `backend/apps/users/views.py`: добавить `from django.db import transaction` (сейчас его нет; `transaction.atomic()` открывает вьюха). `User` уже импортирован (`from .models import User, UserStatus`, `:49`), `json_error` — тоже (`:46`).
  - `backend/apps/users/services/profile_service.py`: добавить `from collections.abc import Callable` (для аннотации `SETTINGS_PATCH_KEYS`). `json` и `re` уже импортированы (`:63`, `:65`), `User` — тоже (`:67`). `transaction` сюда не нужен: `merge_settings` транзакцию не открывает и зовётся только внутри транзакции вьюхи.
- [ ] **Step 5: PASS.** Команда Step 3 — зелёная; затем `../.venv/Scripts/python.exe -m pytest apps/users/tests/ -q` (весь каталог, в т.ч. AC-14 `test_profile_api.py` без правок); затем отдельным запуском `../.venv/Scripts/python.exe -m pytest apps/access/tests/test_gate.py apps/core/tests/test_app_isolation.py -q`. Два pytest одновременно не запускать.
- [ ] **Step 6: Commit** (контроллер; `cc:完了` в `Plans.md` перед коммитом, отступление 3): файлы задачи + `Plans.md`.
  ```
  feat(users): settings_patch — слияние настроек профиля под блокировкой строки

  PATCH profile/me принимает settings_patch: слияние верхнего уровня под
  SELECT … FOR UPDATE, белый список ключей (sidebar_hidden — id пунктов меню,
  до 200, без повторов), null и [] удаляют ключ, вместе с settings — 400,
  все проверки до записи; без кадровой синхронизации; учётка пропала — 404.

  Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
  ```

---

### Task R5.2a: Сторож маршрутов и layout — `routeShell.test.ts` (п.1, часть 1) `[tdd:required]`

**Lane:** B (первая задача полосы; шаги 1–6 — в начале, Step 4 — точка К-0 для полосы A, шаг 7 — после R5.2b и R5.2c). **Depends:** R5.0; зелёный прогон и коммит — после коммитов R5.2b и R5.2c (отступление 2). Спека §2.2 п.7, AC-1…AC-7.

**Files:**
- Create: `frontend/src/app/routing/__tests__/routeShell.test.ts` (каталог новый).
- Run-only: `frontend/src/app/routing/routeDefinitions.test.ts`.
- Не трогать: `routeDefinitions.ts`, `lazyPages.ts`, восемь layout, страницы. Сторож только читает файлы.

**Interfaces** (всё внутри файла теста, чистые функции; тексты источников — аргументами, поэтому синтетические случаи AC-6 идут без файлов дерева):
- Константы:
  - `SRC` — `path.resolve(HERE, '../../..')` от `import.meta.url` (приём `hooks/__tests__/useHRLevelImporters.test.ts`);
  - `MODULE_SHELLS: ReadonlyArray<{ prefix: string; exact?: boolean; layoutTag?: string; layoutFile?: string }>` — по порядку спеки: `/tasks` → `TasksLayout`; `/manage/projects` (`exact`) → `TasksLayout`; `/hr` → `HRLayout`; `/requests` → `RequestsLayout`; `/signoff` → `SignoffShell`; `/contracts` → `ContractsShell`; `/email` → `EmailLayout`; `/bpp` → файл `features/bpp/BppLayout.tsx`; `/tender` → файл `features/tender/TenderLayout.tsx`;
  - `LAYOUT_FILES` — восемь путей от `src/` (спека §2.2 п.7), `LAYOUT_TAGS` — имена их компонентов;
  - `ROUTE_SHELL_EXEMPT: Record<string, { kind: 'profile' | 'picker' | 'oauth' | 'redirect'; reason: string }>` — ровно восемь записей AC-1, у каждой непустая причина;
  - `DISPATCH_TARGETS: Record<string, string[]>` — `'/tasks/list': ['pages/hr/HRTasks.tsx']`, `'/tasks/:id': ['pages/hr/HRTaskDetail.tsx', 'pages/hr/EmployeeTaskDetail.tsx']`.
- Разбор:
  - `parse(file: string, text: string): ts.SourceFile` — `ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)`, `import ts from 'typescript'`;
  - `jsxTags(sf): { name: string; node: ts.Node; pos: number }[]` — обход `ts.forEachChild`: `JsxOpeningElement`/`JsxSelfClosingElement` (имя — `tagName.getText(sf)`, для `a.b` — полное) и `JsxExpression` с идентификатором `mobileNav` (имя `'{mobileNav}'`); порядок — `node.getStart(sf)`;
  - `line(sf, node)` — номер строки для сообщений `file:line`.
- Маршруты:
  - `lazyImportSpecs(sf): Record<string, string>` — у свойства `key` объекта `lazyPages` первый `CallExpression` с `expression.kind === ts.SyntaxKind.ImportKeyword` внутри инициализатора, аргумент — строковый литерал; три формы записей разбираются одинаково;
  - `resolveAlias(spec: string, exists: (p: string) => boolean = fs.existsSync): string | null` — `@/x` → `SRC/x` + первое из `.tsx`, `.ts`, `/index.tsx`, `/index.ts`; возвращает путь от `src/`;
  - `routeFile(route)` — ключ по тождеству `route.component === lazyPages[key]`, затем `lazyImportSpecs` + `resolveAlias`; не нашлось — `throw` с `route.path`.
- Правила (каждое возвращает массив строк-нарушений, пустой — проходит):
  - `checkModuleShell(routePath, relFile, sf)` — подошёл префикс (равен или начинается с `префикс/`; `exact` — только равенство): у `layoutFile` — `relFile` равен ему; у `layoutTag` — в `jsxTags` есть тег; `BackToProfile` не засчитывается;
  - `checkOutsideShell(routePath, sf)` — тег одного из `LAYOUT_TAGS` или `BackToProfile`;
  - `checkRedirectOnly(sf)` — все теги `Navigate`, хотя бы один;
  - `checkHeaderButton(sf)` — для каждого `Header` следующий за ним до следующего `Header` (или конца) `BackToProfile`, который **не в чужой ветке**: `inForeignBranch(button, header)` поднимается от кнопки до первого общего с шапкой предка и смотрит каждое ребро «родитель → ребёнок»: `ConditionalExpression` с ребёнком `whenTrue`/`whenFalse` или `BinaryExpression` с оператором `&&`, `||`, `??` и ребёнком `right` — чужая ветка;
  - `checkLayoutOrder(sf, relFile)` — есть хотя бы один `BackToProfile`; после каждого `Header` первый из `BackToProfile`, `h1`, `h2`, `nav`, `aside`, `SectionNav`, `SectionRibbon`, `Header`, `{mobileNav}` — `BackToProfile`;
  - `checkDispatchMap(routeFileSf, routeRelFile, targets)` — каждый целевой файл существует и импортирован в файле маршрута (`ImportDeclaration`, разрешённый `resolveAlias` путь совпадает).

- [ ] **Step 1: синтетические случаи (FAIL).** `describe('правила на синтетических исходниках')` — по одному `it` на строку AC-6, имена:
  - `it('вне модулей без оболочки — отказ с путём маршрута')`;
  - `it('/hr/x с Header и BackToProfile без HRLayout — отказ; тот же файл на /admin/x — проходит')`;
  - `it('/bpp/x с файлом не BppLayout.tsx — отказ')`;
  - `it('Header … h1 без кнопки — отказ')`, `it('две шапки и одна кнопка между ними — отказ на второй')`;
  - `it('кнопка в чужой ветке ?:, &&, ?? — отказ')` (три исходника), `it('кнопка над тернарным под той же шапкой — проходит')`, `it('шапка и кнопка в одной ветке — проходит')`;
  - `it('теги в комментариях и строках не засчитываются')` (`// <BackToProfile />`, `/* <HRLayout> */`, `'<BackToProfile />'`);
  - `it('переадресация с div — отказ')`, `it('переадресация с <id> в JSDoc и useState<Foo>() — проходит')`;
  - `it('layout с h1 раньше кнопки — отказ')`, `it('layout без кнопки — отказ')`;
  - `it('исключение на несуществующий путь — отказ')`, `it('DISPATCH_TARGETS с неимпортированным файлом — отказ')`;
  - `it('lazyPages: запись на несколько строк и с .then(...) дают путь файла')`, `it('@/x разрешается в x.tsx, без него — в x.ts')` (`exists` подменён).

  Запуск: `cd frontend && npx vitest run src/app/routing/__tests__/routeShell.test.ts` — падают (функций ещё нет).
- [ ] **Step 2: реализация правил** по Interfaces; Step 1 — зелёный.
- [ ] **Step 3: тесты на дереве.**
  - `describe('lazyPages и маршруты')`: `it('каждый защищённый маршрут находит свой файл')`; `it('семь пар кадровых документов, записи на несколько строк и четыре записи с .then разрешены')` — `/hr/personnel-file/settings`, `/conference/history/:sessionId`, `/hr/vacancies`, `/hr/applications`, `/hr/offers` → `features/hr/recruitment/legacyRedirects.tsx`, `/tasks/:id` → `components/tasks/TaskDetailRouter.tsx` (AC-2).
  - `describe('оболочка маршрутов')`: `it('адрес модуля — свой layout, остальные — оболочка или исключение')` (AC-1); `it('ровно восемь исключений с причинами')` (AC-1); `it('переадресации — только Navigate')` — `TasksHome.tsx`, `ConferenceHistory.tsx`, `legacyRedirects.tsx` (AC-3); `it('каждая шапка — с кнопкой')` по файлам маршрутов и целевым файлам `DISPATCH_TARGETS` (AC-4); `it('исключения не гниют')`.
  - `describe('диспетчеры')`: `it('целевые страницы /tasks/list и /tasks/:id — в TasksLayout и с кнопкой у шапки')`; `it('карта совпадает с импортами TasksTablePage.tsx и TaskDetailRouter.tsx')` (AC-7).
  - `describe('восемь layout')`: `it('файлы существуют, кнопка раньше заголовка и меню')`; `it('в TasksLayout ровно два Header, оба проходят')` (AC-5).
  Сообщения отказов — `маршрут → файл:строка: правило`; один `expect(violations).toEqual([])` на `it`, чтобы список нарушений печатался целиком.
- [ ] **Step 4: красный прогон на нетронутых исходниках (точка К-0).**
  1. **Предусловие** — из корня репозитория:
     ```bash
     git diff --quiet HEAD -- \
       frontend/src/features/tasks/board/TasksTablePage.tsx frontend/src/components/tasks/TaskDetailRouter.tsx \
       frontend/src/pages/MyEmployeeCard.tsx frontend/src/pages/hr/HRLogs.tsx \
       frontend/src/pages/conference/ConferenceSessionDetail.tsx frontend/src/pages/AdminUsers.tsx \
       frontend/src/pages/AdminChats.tsx frontend/src/pages/AdminContacts.tsx \
       frontend/src/pages/AdminInfrastructure.tsx frontend/src/pages/Settings.tsx && echo CLEAN
     ```
     `HEAD` здесь — коммит R5.0 или уже R5.1/R5.3 полосы A. Ни один из них этих файлов не трогает, поэтому в `HEAD` они такие же, как на `2d21f6fa`. Нет `CLEAN` — **стоп**: сверку не вести, сообщить контроллеру, какой файл тронут. Остальные исходники R5.2c (`DepartmentFiles.tsx`, `RequireAuth.tsx`) на результат не влияют: у «Файлов отдела» кнопка уже есть, а `RequireAuth` — не файл маршрута.
  2. **Прогон:** `cd frontend && npx vitest run src/app/routing/__tests__/routeShell.test.ts`. Ожидается ровно (отступление 2):
     - правило «адрес модуля» — `/hr/logs`, `/tasks/list`, `/tasks/:id`;
     - правило «оболочка вне модулей» — `/employee/me` (`MyEmployeeCard.tsx`: в ошибке своя `<Link to="/myprofile">`, тега `BackToProfile` нет) и `/conference/history/:sessionId` (`ConferenceSessionDetail.tsx`: ни `BackToProfile`, ни layout);
     - правило «шапка — с кнопкой» — `AdminChats.tsx` (две шапки: ошибка и готовая страница, вторая — по правилу чужой ветки), `AdminContacts.tsx`, `AdminInfrastructure.tsx`, `AdminUsers.tsx`, `conference/ConferenceSessionDetail.tsx`, `MyEmployeeCard.tsx`. `MyProfile.tsx` исключён и в список не входит;
     - AC-2, AC-3, AC-5, AC-7 и синтетические — зелёные.
  3. **Отчёт контроллеру:** вывод прогона целиком. Контроллер сверяет его со списком и объявляет К-0 (раздел «Полосы»). После К-0 полоса A начинает правку исходников R5.2c.

  Список отличается от ожидаемого — **стоп**, сообщение контроллеру с выводом: это либо дефект правила, либо пробел, которого нет в спеке (новая редакция спеки, спека AC-19). Молча не чинить и не подгонять правило.
- [ ] **Step 5: комментарий в шапке теста.** Списки «до правок волны» из Step 4 (все три правила) — с номерами строк, как их напечатал прогон (AC-1, AC-4), и граница статики (спека §2.2 п.7, абзац «Граница статики»). Комментарий описывает дерево `2d21f6fa` и после правок волны не меняется.
- [ ] **Step 6: eslint и tsc.** `npx eslint -c eslint.ci.config.js src/app/routing/__tests__/routeShell.test.ts` — 0 ошибок. tsc — по G-9 с `<задача>` = `R5.2a`, `<re>` = `app/routing/__tests__/routeShell` — ни одной строки (файл новый). Задача паркуется: файл лежит в дереве красным, исполнитель B переходит к R5.2b.
- [ ] **Step 7: зелёный прогон** (когда контроллер сообщил, что R5.2b и R5.2c прошли DoD и лежат в дереве). `npx vitest run src/app/routing/__tests__/routeShell.test.ts src/app/routing/routeDefinitions.test.ts` — зелёные; повтор Step 6.
- [ ] **Step 8: Commit** (контроллер, после коммитов R5.2b и R5.2c; статус `cc:WIP`, отступление 3): файл задачи + `Plans.md`.
  ```
  test(routing): сторож оболочки маршрутов — layout модуля или «Назад в профиль»

  routeShell.test.ts разбирает исходники компилятором typescript: адрес модуля
  рендерит свой layout (MODULE_SHELLS), прочие защищённые — BackToProfile,
  каждая шапка — с кнопкой не из чужой ветки, диспетчеры — вместе с целевыми
  страницами (DISPATCH_TARGETS), порядок кнопки в восьми layout; исключения —
  ROUTE_SHELL_EXEMPT с причиной.

  Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
  ```

---

### Task R5.2b: Кнопка «в профиль» на всех состояниях страниц вне модулей и `/hr/logs` в `HRLayout` (п.1, часть 2) `[tdd:required]`

**Lane:** B (вторая задача полосы, после шагов 1–6 R5.2a). **Depends:** R5.0. Спека §2.2 п.1–4 (без «Файлов отдела»), AC-8…AC-13, AC-18.

**Files:**
- Modify: `frontend/src/pages/MyEmployeeCard.tsx` — `<BackToProfile className="mb-4" />` первой строкой `<main>` на загрузке, ошибке и готовой странице; своя кнопка «Назад» (`:47-55`) и импорт `ArrowLeft`, если он больше не нужен, снимаются; в ошибке — фраза `profile.employeeCardMissing` без встроенной ссылки (п.1).
- Modify: `frontend/src/pages/hr/HRLogs.tsx` — содержимое внутри `HRLayout title={t('hr.pages.logs.title')} subtitle={t('hr.pages.logs.subtitle')}`; `Header`, `main`, `BackToProfile`, `h1` и подзаголовок снимаются; фильтры и список без изменений; пункта меню нет (п.2).
- Modify: `frontend/src/pages/conference/ConferenceSessionDetail.tsx` — в `PageShell` (`:213-220`) первой строкой `<main>` `<BackToProfile className="mb-4" />`; «К списку встреч» остаётся (п.3). `ParticipantsSummary` (экспорт) не меняется.
- Modify: `frontend/src/pages/AdminUsers.tsx`, `frontend/src/pages/AdminContacts.tsx`, `frontend/src/pages/AdminInfrastructure.tsx`, `frontend/src/pages/Settings.tsx` — загрузка, ошибка (и «нет данных» у `AdminContacts`) в той же оболочке, что готовая страница: `Header` + `main` + `BackToProfile` вверху, прежние тексты; образец — локальная `Shell` у `AdminMailboxes.tsx:328-336` (п.4).
- Modify: `frontend/src/pages/AdminChats.tsx` — загрузка и ошибка — как выше; на готовой странице `<BackToProfile className="mb-4" />` первой строкой `<main>` (`:104`) над тернарным `selectedRoomId ? … : …`, из ветки списка кнопка (`:203`) снимается, заголовок «Управление чатами» и `ArrowLeft` «к списку» остаются (п.4).
- Create test: `frontend/src/pages/__tests__/PageBackToProfileStates.test.tsx`.
- Run-only: `src/pages/__tests__/NoAccessNotFound.test.tsx` (AC-18), `src/pages/conference/__tests__/ConferenceHistory.test.tsx`, `src/pages/conference/__tests__/ParticipantsSummary.test.tsx`, `src/components/contracts/FrozenNotice.test.tsx`, `src/features/payroll/__tests__/PayrollPage.test.tsx`, `src/app/routing/__tests__/routeShell.test.ts` (по ходу: его нарушения по файлам задачи должны исчезнуть).
- Не трогать: `pages/NoAccess.tsx`, `pages/noAccessSections.ts`, `components/BackToProfile.tsx`, `components/hr/HRLayout.tsx`, словари.

**Моки теста** (спека, абзац перед AC-8; У-2):
- `vi.mock('@/components/Header', () => ({ Header: () => <header data-testid="page-header" /> }))` — закрывает и относительный `../components/Header` (`AdminUsers.tsx:11`, `AdminChats.tsx:6`);
- `vi.mock('@/components/profile/ProfileSidebar', () => ({ default: () => <nav data-testid="profile-sidebar" /> }))` — для `Settings` (У-2);
- `vi.mock('@/components/hr/HRLayout', …)` — обёртка с `data-testid="hr-layout"` и заголовком `title` (AC-9). **Мок отдаёт оба экспорта** — у `HRLayout.tsx` есть и именованный (`:105`), и `default` (`:184`):
  ```tsx
  vi.mock('@/components/hr/HRLayout', () => {
    const HRLayoutMock = ({ title, children }: { title?: React.ReactNode; children?: React.ReactNode }) => (
      <div data-testid="hr-layout"><h1>{title}</h1>{children}</div>
    );
    return { default: HRLayoutMock, HRLayout: HRLayoutMock };
  });
  ```
  `HRLogs.tsx` импортирует его **по умолчанию** (`import HRLayout from '@/components/hr/HRLayout'`), как кадровые страницы `HRAccounts`, `HRArchive`. С обоими экспортами форма импорта на мок не влияет.
- данные страниц — моки их API-модулей (`@/api/hr` `fetchMyEmployeeCard`, `@/api/client`, `messengerApi` и т.д.): «висит» — `new Promise(() => {})`, «ошибка» — `Promise.reject(...)` с нужным статусом;
- рендер — `renderWithProviders` (`src/test/renderWithProviders.tsx`, в нём `retry: false`), маршрут с параметром — через `Routes`, как в соседних тестах страниц.

**Тексты** — отрисованные, по настоящему ru-словарю (У-4), сверены на `2d21f6fa`:

| Где | Вызов | Тест ищет |
|---|---|---|
| `BackToProfile` | `common.backToProfile` | «Назад в профиль» |
| `MyEmployeeCard` | `profile.loading` / `profile.employeeCardMissing` / `common.back` | «Загрузка...» / «Карточка сотрудника не найдена.» / кнопка «Назад» |
| `HRLogs` → мок `HRLayout` | `hr.pages.logs.title` | «Журнал действий» |
| `ConferenceSessionDetail` | `conference.detail.notFound` / `conference.detail.backToList` | «Встреча не найдена или у вас нет к ней доступа» / ссылка «К списку встреч» |
| `AdminUsers` | литералы в JSX | «Loading...» / «Access Denied» |
| `AdminChats` | `admin.chats.accessDeniedTitle` / `title` / `viewHistory` / `noMessages` | «В доступе отказано» (не «Access Denied» по умолчанию) / «Управление чатами» / кнопка «Просмотр истории» / «Нет сообщений в этом чате.» |
| `AdminContacts` | `common.loading` / `admin.contacts.accessDeniedTitle` / `internalErrorTitle` / `noDataTitle` | «Загрузка...» / «В доступе отказано» / «Внутренняя ошибка сервера» / «Данные не получены» |
| `AdminInfrastructure` | загрузка — только `Loader2` / `admin.infrastructure.accessDenied` | текста нет — только `page-header` и ссылка / «Доступ закрыт» |
| `Settings` | `profile.loading` / `profile.error` | «Загрузка...» / «Ошибка загрузки профиля» |

Если при исполнении текст в словаре окажется другим — тест берёт его из словаря (`ru/translation.json`) и не меняет словарь (G-7).

**Кнопка «к списку» в `AdminChats`** (`:108-114`) — голый `<button>` с одной иконкой `ArrowLeft`, без текста и `aria-label`, поэтому по роли с именем её не найти. `aria-label` **не добавляется**: нужен новый ключ словаря, а словари правит только R5.3 (G-7). Тест находит кнопку по месту — первая `button` строки заголовка открытого чата:
```tsx
const roomHeading = screen.getByRole('heading', { level: 2, name: /<название комнаты из мока>/ });
const backToList = within(roomHeading.parentElement!.parentElement!).getAllByRole('button')[0];
```
Здесь `h2` → его `div` → строка `div.p-4.border-b`, где кнопка стоит первой.

Помощник файла: `expectBackToProfileOnce()` — `screen.getAllByRole('link', { name: 'Назад в профиль' })` длины 1, `href` = `/myprofile`.

- [ ] **Step 1: тесты (FAIL).** `describe` на страницу:
  - `MyEmployeeCard`: `it('загрузка, ошибка и готовая — одна ссылка в профиль, своей кнопки «Назад» нет')` — `queryByRole('button', { name: 'Назад' })` = `null` (точное имя; ссылка «Назад в профиль» — `link`, а не `button`); `it('в ошибке ссылки внутри фразы нет')` — у элемента с «Карточка сотрудника не найдена.» нет потомка `a` (AC-8).
  - `HRLogs`: `it('рендерится в HRLayout с заголовком журнала, своей шапки нет')` — `hr-layout` есть, внутри него «Журнал действий», `page-header` нет (AC-9).
  - `ConferenceSessionDetail`: `it('загрузка, «не найдена» и готовая — ссылка в профиль')`; `it('«К списку встреч» на «не найдена» и готовой странице на месте')` (AC-10).
  - `AdminUsers`, `AdminInfrastructure`: `it('загрузка и ошибка — шапка, ссылка в профиль, прежний текст')` (AC-11).
  - `AdminChats`: `it('загрузка и ошибка — шапка, ссылка в профиль, прежний текст')` (ошибка — «В доступе отказано»); `it('список и открытый чат — ровно одна ссылка в профиль')` — одна комната с `title` в моке, виден заголовок «Управление чатами», ссылка одна; `userEvent.click` по кнопке «Просмотр истории» → сообщения замоканы пустым списком, видно «Нет сообщений в этом чате.», ссылка по-прежнему одна с `href="/myprofile"`; щелчок по `backToList` (см. «Кнопка «к списку»» выше) → снова «Управление чатами», ссылка одна (AC-11).
  - `AdminContacts`: `it('загрузка, 403, 500 и «нет данных» — шапка, ссылка в профиль, прежний текст')` (`it.each`, AC-12).
  - `Settings`: `it('без профиля в кэше загрузка и ошибка — шапка, ссылка в профиль, прежний текст')` — `localStorage` без `cached_profile`; «Загрузка...» и «Ошибка загрузки профиля» (AC-13).

  Запуск: `cd frontend && npx vitest run src/pages/__tests__/PageBackToProfileStates.test.tsx` — падают.
- [ ] **Step 2: реализация** по «Files», страница за страницей; после каждой — её `describe` зелёный (`-t '<имя describe>'`).
- [ ] **Step 3: PASS.** `npx vitest run src/pages/__tests__/PageBackToProfileStates.test.tsx src/pages/__tests__/NoAccessNotFound.test.tsx src/pages/conference/__tests__/ConferenceHistory.test.tsx src/pages/conference/__tests__/ParticipantsSummary.test.tsx src/components/contracts/FrozenNotice.test.tsx src/features/payroll/__tests__/PayrollPage.test.tsx` — зелёные (падения только из списка R5.0). Затем `npx vitest run src/app/routing/__tests__/routeShell.test.ts`: по файлам задачи нарушений не осталось — нет `/hr/logs`, `/employee/me`, `/conference/history/:sessionId` и шести файлов правила «шапка — с кнопкой». Если R5.2c ещё не в дереве, остаются ровно `/tasks/list` и `/tasks/:id` в правиле «адрес модуля»; если уже в дереве — сторож зелёный.
- [ ] **Step 4: tsc и eslint.** tsc — по G-9 с `<задача>` = `R5.2b`, `<re>` = `pages/(MyEmployeeCard|hr/HRLogs|conference/ConferenceSessionDetail|AdminUsers|AdminChats|AdminContacts|AdminInfrastructure|Settings)\.tsx|pages/__tests__/PageBackToProfileStates` — у изменённых не больше, чем в `R5.0/tsc.txt`, у теста — ноль; `npx eslint -c eslint.ci.config.js <восемь страниц> src/pages/__tests__/PageBackToProfileStates.test.tsx` — 0 ошибок. Проверка AC-18: `git diff --stat -- frontend/src/pages/NoAccess.tsx frontend/src/pages/noAccessSections.ts` — пусто.
- [ ] **Step 5: Commit** (контроллер; статус `cc:WIP`, отступление 3): файлы задачи + `Plans.md`.
  ```
  fix(ui): «Назад в профиль» на всех состояниях страниц вне модулей, журнал HR — в HRLayout

  /employee/me, карточка встречи, загрузка и ошибки AdminUsers, AdminChats
  (кнопка — над переключением «список / открыт чат»), AdminContacts,
  AdminInfrastructure, Settings; /hr/logs — внутри HRLayout без пункта меню.

  Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
  ```

---

### Task R5.2c: Заглушки загрузки задач, «Файлы отдела», «Права не загрузились» (п.1, часть 3) `[tdd:required]`

**Lane:** A (третья задача полосы, после R5.3). **Depends:** R5.0; Step 2 (правка исходников) — только после **К-0** (отступление 2). Step 1 (только тест-файлы) можно делать и раньше. Спека §2.2 п.4 («Файлы отдела»), п.5, п.6, AC-14…AC-17.

**Files:**
- Modify: `frontend/src/pages/DepartmentFiles.tsx` — загрузка папок (`:409-419`): `<BackToProfile className="mb-0" keepOnPhone />` над индикатором.
- Modify: `frontend/src/features/tasks/board/TasksTablePage.tsx` — заглушка `permissions.isLoading` (`:19-26`) внутри `<TasksLayout title={t('tasks.nav.tasks', 'Задачи')}>`; импорты — `import { TasksLayout } from '@/components/tasks/TasksLayout'` (именованный, как `HRTaskDetail.tsx:5`) и `useTranslation`; переадресация и выбор страницы не меняются.
- Modify: `frontend/src/components/tasks/TaskDetailRouter.tsx` — заглушка `isLoading` (`:21-27`) внутри `<TasksLayout title={t('tasks.pages.detail.loading')}>`, как `HRTaskDetail.tsx:199`; импорт `TasksLayout` — именованный, как выше; выбор страницы не меняется.
- Modify: `frontend/src/components/RequireAuth.tsx` — в «Права не загрузились» (`:141-158`) над текстом `<BackToProfile className="mb-0" keepOnPhone />`; заглушка загрузки прав (`:129-135`) не меняется.
- Modify tests: `frontend/src/pages/__tests__/DepartmentFiles.test.tsx` (новый `it`), `frontend/src/components/RequireAuth.test.tsx` (новый `it`), `frontend/src/features/tasks/board/__tests__/TasksTablePage.test.tsx` (новый `it` + одна разрешённая правка — новый `vi.mock` для `TasksLayout`, AC-16; сейчас файл его не мокает). Прежние `it`/`expect` не меняются.
- Create test: `frontend/src/components/tasks/__tests__/TaskDetailRouter.test.tsx`.
- Run-only: `src/app/routing/routeDefinitions.test.ts`, `src/app/routing/__tests__/routeShell.test.ts` (файл полосы B, к этому времени он в дереве — Step 3).

**Мок `TasksLayout`** — один и тот же в `TasksTablePage.test.tsx` и `TaskDetailRouter.test.tsx`, **с обоими экспортами** (у `TasksLayout.tsx` есть именованный `:91` и `default` `:286`):
```tsx
vi.mock('@/components/tasks/TasksLayout', () => {
  const TasksLayoutMock = ({ children }: { children?: React.ReactNode }) => (
    <div data-testid="tasks-layout">{children}</div>
  );
  return { default: TasksLayoutMock, TasksLayout: TasksLayoutMock };
});
```
С обоими экспортами форма импорта в исходнике на мок не влияет, и разрешённая правка мока в `TasksTablePage.test.tsx` остаётся одной. Прежние `it` этого файла рендерят `Navigate` или `HRTasks` вне layout, поэтому мок их не меняет.
- Не трогать: `TasksLayout.tsx`, `HRTaskDetail.tsx`, `EmployeeTaskDetail.tsx`, `HRTasks.tsx`, `NoAccess.tsx`, словари.

- [ ] **Step 1: тесты (FAIL).**
  - `DepartmentFiles.test.tsx`: `it('пока папки грузятся — ссылка в профиль без calm:max-md:hidden')` — запрос папок висит; ссылка «Назад в профиль» и «Загрузка папок...» (`files.loadingFolders`, У-4) видны; `link.className` не содержит `calm:max-md:hidden` (AC-14).
  - `TaskDetailRouter.test.tsx` (новый): моки `@/components/tasks/TasksLayout` (форма — «Мок `TasksLayout`» выше), `@/hooks/useActiveProfile`, `@/hooks/usePermissions`, `@/features/tasks/board/hooks/useBoard` (`useMarkSeen: () => undefined`), `@/pages/hr/HRTaskDetail` и `@/pages/hr/EmployeeTaskDetail` (метки). `it('пока профиль грузится — заглушка внутри TasksLayout')`; `it('сотрудник с tasks:read — EmployeeTaskDetail')`; `it('администратор задач — HRTaskDetail')`; `it('без профиля — HRTaskDetail')` (AC-15).
  - `TasksTablePage.test.tsx`: разрешённая правка — новый `vi.mock` из «Мок `TasksLayout`» выше; новый `it('пока права грузятся — заглушка внутри TasksLayout, переадресации нет')` — `access.loading = true`, `tasks-layout` есть, `Where` не отрисован (AC-16).
  - `RequireAuth.test.tsx`: `it('права не загрузились — ссылка в профиль без calm:max-md:hidden')` — `isError: true`. В этом файле `t` замокан `(key) => key` (`:55-58`, У-4), поэтому ссылка ищется по адресу (`container.querySelector('a[href="/myprofile"]')`, её текст — `common.backToProfile`), без `calm:max-md:hidden`; текст `auth.errors.permissionsUnavailable` и кнопка `getByRole('button', { name: 'common.retry' })` на месте; содержимое страницы не отрисовано (AC-17).

  Запуск: `cd frontend && npx vitest run src/pages/__tests__/DepartmentFiles.test.tsx src/components/tasks/__tests__/TaskDetailRouter.test.tsx src/features/tasks/board/__tests__/TasksTablePage.test.tsx src/components/RequireAuth.test.tsx` — новые `it` падают, прежние зелёные.
- [ ] **Step 2: реализация** по «Files» — **только после К-0** (контроллер сообщил «К-0 пройдена»). Нет сообщения — ждать, исходники не трогать.
- [ ] **Step 3: PASS.** Команда Step 1 + `src/app/routing/routeDefinitions.test.ts` — зелёные. Затем `npx vitest run src/app/routing/__tests__/routeShell.test.ts`: в правиле «адрес модуля» нет `/tasks/list` и `/tasks/:id`. Если R5.2b ещё не в дереве, сторож по-прежнему красный на её пробелах (`/hr/logs`, `/employee/me`, `/conference/history/:sessionId`, шесть файлов правила «шапка — с кнопкой») — это ожидаемо; если уже в дереве — сторож зелёный.
- [ ] **Step 4: tsc и eslint.** tsc — по G-9 с `<задача>` = `R5.2c`, `<re>` = `pages/DepartmentFiles|pages/__tests__/DepartmentFiles|board/TasksTablePage|board/__tests__/TasksTablePage|tasks/TaskDetailRouter|tasks/__tests__/TaskDetailRouter|components/RequireAuth` (шаблон `components/RequireAuth` покрывает и `RequireAuth.tsx`, и `RequireAuth.test.tsx`) — у изменённых не больше, чем в `R5.0/tsc.txt`, у `tasks/__tests__/TaskDetailRouter.test.tsx` — ни одной строки; `npx eslint -c eslint.ci.config.js src/pages/DepartmentFiles.tsx src/features/tasks/board/TasksTablePage.tsx src/components/tasks/TaskDetailRouter.tsx src/components/RequireAuth.tsx src/pages/__tests__/DepartmentFiles.test.tsx src/components/tasks/__tests__/TaskDetailRouter.test.tsx src/features/tasks/board/__tests__/TasksTablePage.test.tsx src/components/RequireAuth.test.tsx` — 0 ошибок.
- [ ] **Step 5: Commit** (контроллер; статус `cc:WIP`, отступление 3): файлы задачи + `Plans.md`.
  ```
  fix(ui): заглушки /tasks/list и /tasks/:id — в TasksLayout, «в профиль» у «Файлов отдела» и «Права не загрузились»

  Пока грузятся права или профиль, диспетчеры задач рисуют заглушку внутри
  TasksLayout; загрузка папок «Файлов отдела» и экран «Права не загрузились»
  получают BackToProfile с keepOnPhone (шапки на них нет).

  Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
  ```

---

### Task R5.3: «Настроить меню» в сайдбаре профиля (п.3, фронт) `[tdd:required]`

**Lane:** A (вторая задача полосы). **Depends:** коммит R5.1 (контракт `settings_patch`). Спека §2.3, AC-1…AC-17 с AC-6a.

**Files:**
- Create: `frontend/src/components/profile/sidebarPrefs.ts`.
- Modify: `frontend/src/components/profile/ProfileSidebar.tsx` — `useActiveProfile`, `availableIds`, скрытие в обычном режиме, режим «Настроить меню». Пропсы и вызывающие страницы не меняются.
- Modify: `frontend/src/api/users.ts` — `patchProfileSettings`.
- Modify: `frontend/src/types/userProfile.ts` — `settings.sidebar_hidden?: string[]` (`:30-33`).
- Modify: `frontend/public/locales/ru/translation.json`, `frontend/public/locales/en/translation.json` — `profile.sidebar.customize.{open,title,hint,reset,cancel,done,saved,saveError,locked}`.
- Create tests: `frontend/src/components/profile/__tests__/sidebarPrefs.test.ts`, `frontend/src/components/profile/__tests__/ProfileSidebarCustomize.test.tsx`.
- Run-only: `components/profile/__tests__/ProfileSidebar.test.tsx` (AC-16, без правок), `src/lib/i18n/__tests__/translationKeys.test.ts`, `src/components/__tests__/RadixLayerStack.test.tsx`.
- Не трогать: `MyProfile.tsx`, `Settings.tsx` (R5.2b), `components/Header.tsx`, `components/BottomNav.tsx`, `components/GlobalSearch.tsx`, `app/navigation/*`, `app/routing/*`, `RequireAuth.tsx` (R5.2c).

**Interfaces** (спека §2.3 п.1, п.5):
- `sidebarPrefs.ts`: `SIDEBAR_HIDDEN_KEY = 'sidebar_hidden'`; `NON_HIDEABLE: readonly string[] = ['profile', 'settings']`; `MENU_ITEM_ID = /^[a-z0-9][a-z0-9-]{0,63}$/`; `readHidden(settings: unknown): Set<string>`; `nextHidden(base: Iterable<string>, availableIds: readonly string[], draftHidden: ReadonlySet<string>): string[] | null`; `buildSidebarPatch(base, availableIds, draftHidden): Record<string, string[] | null>` = `{ [SIDEBAR_HIDDEN_KEY]: nextHidden(...) }`; `isUnchanged(stored: ReadonlySet<string>, next: string[] | null): boolean` — множества `next ?? []` и `stored` равны.
- `nextHidden`: сначала id из `base`, которых нет в `availableIds`, в прежнем порядке; затем id из `draftHidden`, которые есть в `availableIds`, в порядке `availableIds`; без `NON_HIDEABLE`, без повторов; пусто → `null`.
- `api/users.ts`: `patchProfileSettings(patch: Record<string, unknown>): Promise<UserProfile>` — `FormData` с одним полем `settings_patch = JSON.stringify(patch)`, `api.patch<UserProfile>(apiPath('users', 'profile/me'), form, { headers: { 'Content-Type': 'multipart/form-data' } })`, возвращает `data`. Ключа `sidebar_hidden` не знает.
- `ProfileSidebar.tsx`:
  - `const { activeProfile } = useActiveProfile()`, `stored = readHidden(activeProfile?.settings)`;
  - `availableIds` — id пунктов по правам и рубильникам до поиска и скрытия, в порядке отрисовки;
  - обычный режим: пункт из `stored` не рисуется и не находится поиском, счётчик раздела — по видимым, пустой раздел не рисуется;
  - режим (`customizing`, черновик `draft: Set<string>`, `resetAll: boolean`, `saving: boolean`): кнопка `Settings2` рядом с поиском (`aria-label` = `profile.sidebar.customize.open`, `aria-pressed`); строка «Настройка меню» — «Сбросить», «Отмена», «Готово» и подсказка; разделы раскрыты (`forceOpen`), `localStorage` свёрнутости не меняется; строка пункта — иконка, подпись и `Switch` (`aria-checked` = виден), без ссылки и `onClick`; у `profile`/`settings` — включён и `disabled`, подсказка `locked`;
  - «Готово»: `base = resetAll ? [] : [...stored]`, `next = nextHidden(base, availableIds, draft)`; `isUnchanged(stored, next)` → выйти без запроса; иначе `patchProfileSettings(buildSidebarPatch(base, availableIds, draft))`, кнопки режима заблокированы, пока идёт запрос; успех — `queryClient.setQueryData(profileQueryKey, ответ)`, `writeCachedProfile(ответ)`, выход, `toast.success(t('profile.sidebar.customize.saved', 'Меню сохранено'))`; ошибка — `reportApiError(err, t('profile.sidebar.customize.saveError', 'Не удалось сохранить меню'))`, режим, черновик и `resetAll` остаются;
  - **атрибут `data-menu-id={item.id}`** — у корневого элемента строки пункта в обоих режимах: у ссылки в обычном режиме и у строки-переключателя в режиме настройки. Сейчас id пункта в DOM не попадает (`ProfileSidebar.tsx:550-622` — только `key={item.id}` у `SidebarItem`), а AC-12 проверяет id отрисованных пунктов. Атрибут — единственный новый в разметке; вид и поведение он не меняет, `ProfileSidebar.test.tsx` на него не опирается;
  - литерала `sidebar_hidden` в файле нет; импортирует `readHidden`, `buildSidebarPatch`, `nextHidden`, `isUnchanged`, `NON_HIDEABLE` из `./sidebarPrefs`.

  Условие «без изменений» — ровно `isUnchanged(stored, next)`, отдельной ветки для `resetAll` нет: `stored` — полное `readHidden(...)`, включая id недоступных пунктов, поэтому «Сбросить» при сохранённом `['hr-employees']` даёт `next = null` против `{'hr-employees'}` — изменение, запрос уходит (AC-6a); после «Отмена» признак сброса забыт, `base = stored`, и «Готово» без правок запроса не шлёт.

- [ ] **Step 1: `sidebarPrefs.test.ts` (FAIL).**
  - `describe('readHidden')`: `it.each` входов AC-11 → пусто/пусто/пусто/пусто/пусто/`{'ok-1'}`/пусто.
  - `describe('nextHidden')`: `it('сохранённые вне availableIds — в прежнем порядке, затем черновик в порядке availableIds')`; `it('без повторов и без profile/settings')`; `it('id черновика вне availableIds отброшен')`; `it('пусто — null')`; `it('база [] не несёт id вне availableIds')`.
  - `describe('buildSidebarPatch')`: `it('ровно один ключ SIDEBAR_HIDDEN_KEY со значением nextHidden, в т.ч. null')`.
  - `describe('isUnchanged')`: пять пар AC-11.
  - `describe('MENU_ITEM_ID')`: `it('source равен шаблону сервера')` — `'^[a-z0-9][a-z0-9-]{0,63}$'` (AC-12).
  - `describe('sidebar_hidden читает только sidebarPrefs')` (AC-15, приём `useHRLevelImporters.test.ts`): `it('литерал встречается только в sidebarPrefs.ts и types/userProfile.ts')` — обход `src/`, `.ts`/`.tsx`, кроме `__tests__` и `*.test.*`; `it('ProfileSidebar импортирует readHidden и buildSidebarPatch из ./sidebarPrefs')`.

  Запуск: `cd frontend && npx vitest run src/components/profile/__tests__/sidebarPrefs.test.ts` — падает.
- [ ] **Step 2: `sidebarPrefs.ts`, тип и `patchProfileSettings`.** Step 1 зелёный, кроме проверки импорта в `ProfileSidebar.tsx` (она — после Step 5).
- [ ] **Step 3: `ProfileSidebarCustomize.test.tsx` (FAIL).** Моки — как в `ProfileSidebar.test.tsx` (`usePermissions` с настраиваемыми `levels`/`nodes`, `useContractsFreeze`, `useServiceStatus`, звуковой модал), плюс `@/api/client` с `get` (отклоняется) и `patch: vi.fn()`; `sonner` `toast` и `@/lib/apiError` `reportApiError` — шпионы. Профиль — `localStorage.setItem('cached_profile', JSON.stringify({...settings: {sidebar_hidden: …}}))` до рендера (токена нет, `useActiveProfile` запрос не шлёт и берёт кэш). Рендер — `renderWithProviders(<ProfileSidebar … />)`, кэш запросов — из `queryClient`. Помощник `lastPatch()` — `JSON.parse((api.patch.mock.calls[0][1] as FormData).get('settings_patch'))` и проверка, что в `FormData` одно поле. Тесты:
  - `it('кнопка «Настроить меню» — переключатели вместо ссылок, разделы раскрыты')` (AC-1);
  - `it('выключить «Календарь» и «Файлы отдела», «Готово» — один PATCH, кэш — ответ сервера')` (AC-2);
  - `it('скрытый пункт не рисуется, не находится поиском, счётчик раздела меньше')` (AC-3);
  - `it('profile и settings не скрываются ни при записи, ни при чтении')` (AC-4);
  - `it('сохранённый недоступный id остаётся в записи')` (AC-5);
  - `it('«Сбросить» → «Готово» — null, всё видно')` (AC-6);
  - `it('«Сбросить» забывает недоступные: один PATCH null')`, `it('«Сбросить», выключить «Файлы отдела» — только files')`, `it('«Сбросить» → «Отмена» → «Готово» без правок — запроса нет')` (AC-6a);
  - `it('«Отмена» — без запроса, видимость прежняя')` (AC-7);
  - `it('«Готово» без изменений, после возврата и при другом порядке — без запроса')`, `it('мусор и profile в сохранённом не мешают и в запись не попадают')` (AC-8);
  - `it('400 — тост ошибки, режим и черновик на месте, кнопки доступны')` (AC-9);
  - `it('раздел со всеми скрытыми не рисуется, в режиме — есть')` (AC-10; «Мониторинг» при правах на его пункты);
  - `it('каждый id отрисованного пункта подходит под MENU_ITEM_ID')` — все права и все подмодули `bpp`/`tender` (AC-12). Обычный режим: `ids = [...container.querySelectorAll('[data-menu-id]')].map((el) => el.getAttribute('data-menu-id'))`; список не пуст, без повторов, каждый id проходит `MENU_ITEM_ID.test`. Затем режим настройки: число `[data-menu-id]` равно числу `role="switch"`; выключить каждый не-`disabled` переключатель, «Готово» → множество `lastPatch().sidebar_hidden` равно множеству `ids` без `NON_HIDEABLE`. Так id сверяются и с разметкой, и с тем, что реально уходит на сервер;
  - `it('поиск сужает строки, пункт без прав не появляется ни в одном режиме')`, `it('поиск не теряет черновик')` (обе половины AC-13);
  - `it('скрытый в кэше профиля — скрыт с первого кадра')` (AC-14);
  - `it('звуковые настройки видны в обоих режимах без переключателя')` (AC-17).

  Запуск: `npx vitest run src/components/profile/__tests__/ProfileSidebarCustomize.test.tsx` — падают.
- [ ] **Step 4: словари** — девять ключей `profile.sidebar.customize.*` в ru и en, тексты спеки («Настроить меню», «Настройка меню», «Выключите пункты, которые не нужны в меню», «Сбросить», «Отмена», «Готово», «Меню сохранено», «Не удалось сохранить меню», «Этот пункт всегда в меню»). **Одна операция записи на файл, только добавление**: ru-словарь читают все тесты обеих полос (`src/test/setup.ts`, У-4), промежуточный невалидный JSON уронил бы чужой прогон. После записи — `node -e "JSON.parse(require('fs').readFileSync('public/locales/ru/translation.json','utf8'))"` и то же для `en` проходят. Существующие ключи не меняются. Тест `ProfileSidebarCustomize.test.tsx` после этого шага ищет тексты из словаря (У-4).
- [ ] **Step 5: `ProfileSidebar.tsx`** по Interfaces.
- [ ] **Step 6: PASS.** `npx vitest run src/components/profile/__tests__/sidebarPrefs.test.ts src/components/profile/__tests__/ProfileSidebarCustomize.test.tsx src/components/profile/__tests__/ProfileSidebar.test.tsx src/lib/i18n/__tests__/translationKeys.test.ts src/components/__tests__/RadixLayerStack.test.tsx` — зелёные; `ProfileSidebar.test.tsx` — без правок (AC-16).
- [ ] **Step 7: tsc и eslint.** tsc — по G-9 с `<задача>` = `R5.3`, `<re>` = `components/profile/(ProfileSidebar|sidebarPrefs|__tests__/sidebarPrefs|__tests__/ProfileSidebarCustomize)|api/users\.ts|types/userProfile` — у изменённых не больше, чем в `R5.0/tsc.txt`, у новых — ноль; `npx eslint -c eslint.ci.config.js src/components/profile/ProfileSidebar.tsx src/components/profile/sidebarPrefs.ts src/api/users.ts src/types/userProfile.ts src/components/profile/__tests__/sidebarPrefs.test.ts src/components/profile/__tests__/ProfileSidebarCustomize.test.tsx` — 0 ошибок, новых `react-hooks/*` нет.
- [ ] **Step 8: Commit** (контроллер; статус `cc:WIP`, отступление 3): файлы задачи + `Plans.md`.
  ```
  feat(profile): «Настроить меню» — пользователь сам скрывает пункты сайдбара

  Режим с переключателями, «Сбросить», «Отмена», «Готово»: черновик и одна
  запись через settings_patch (sidebarPrefs.buildSidebarPatch); «Мой профиль»
  и «Настройки» не скрываются; id недоступных пунктов сохраняются, «Сбросить»
  забывает и их; скрытый пункт не находит поиск. Права скрытие не меняет.

  Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
  ```

---

### Точки контроллера К-0, К-1 и К-2

**К-0 — красный прогон сторожа сверен** (после R5.2a Step 4, до R5.2c Step 2):
- [ ] Полоса B прислала вывод R5.2a Step 4 и подтвердила предусловие (`CLEAN`).
- [ ] Вывод совпал со списком отступления 2 по всем трём правилам, остальные `it` зелёные.
- [ ] Совпал — сообщить полосе A «К-0 пройдена» (R5.2c Step 2 разрешён). Не совпал — волна стоит: разбор с полосой B (дефект правила или новый пробел → новая редакция спеки), R5.2c Step 2 не начинается.

**К-1 — полные проверки** (после коммитов R5.1, R5.2a, R5.2b, R5.2c, R5.3; `git status --porcelain` показывает только `Plans.md` или пусто):
- [ ] `cd frontend && mkdir -p ../.superpowers/r5-snap/K-1 && npx tsc --noEmit -p tsconfig.app.json > ../.superpowers/r5-snap/K-1/tsc.txt 2>&1; grep -c "error TS" ../.superpowers/r5-snap/K-1/tsc.txt` — не больше `grep -c "error TS" ../.superpowers/r5-snap/R5.0/tsc.txt` (база R5.0, ожидается 124).
- [ ] `npx vitest run` целиком — падают только тесты из списка R5.0.
- [ ] `npx eslint . -c eslint.ci.config.js` — 0 ошибок.
- [ ] `npm run build` — бюджет не превышен; `totalJS`/`totalAssets` против R5.0.
- [ ] `cd backend && ../.venv/Scripts/python.exe -m pytest apps/users/tests/ -q`, затем `../.venv/Scripts/python.exe -m pytest apps/access/tests/test_gate.py apps/core/tests/test_app_isolation.py -q`.
- [ ] Провал — задача возвращается своей полосе (G-«Коммиты»), затем повтор К-1.

**К-2 — браузер** (контроллер; стенд `docker compose -f docker-compose.test-local.yml up -d --build`, затем `./scripts/bpp-e2e-seed.sh`; пилот `hi-tech-group` — хост `group.localhost:3000`):
- [ ] **Спека §2.2 AC-19** (п.1, R5.2a/b/c): 1280 px, под `admin` — каждый защищённый маршрут `routeDefinitions.ts` (параметрические — на существующем объекте) и каждый пункт меню `/bpp` и `/tender`. Состояния: «не найдено» (`/tasks/999999`, `/conference/history/999999`, `/hr/employees/999999`), «нет доступа» (рядовой сотрудник на `/admin/users`, `/hr/employees`, `/bpp/budgets`), «Права не загрузились» (ответ `/api/access/v1/me` заблокирован в DevTools), «открыт чат» на `/admin/chats`. На 390 px — `/employee/me`, `/hr/logs`, `/admin/users`: кнопки нет там, где есть шапка. Итог — таблица «маршрут → есть / нет» в сообщении коммита R5.4. Новый пробел — новая редакция спеки, затем правка; молча не чинится.
- [ ] **Спека §2.3 AC-18** (п.3, R5.3): 1280 и 390 px — скрыть «Календарь» на `/myprofile` → перезагрузка — скрыт на `/myprofile` и `/settings`; в другом браузере той же учёткой — скрыт; `/calendar` по адресу открывается; «Сбросить» → снова виден; в БД стенда у пользователя `settings` сохранил прежние ключи (запрос `psql` на `:55432`).

---

### Task R5.4: Документация по итогам волны `[tdd:skip:docs-only]`

**Lane:** контроллер (или полоса, закончившая первой). **Depends:** R5.2a, R5.2b, R5.2c, R5.3, К-1, К-2. Спека §2.4.

**Files:** `API.md`, `STRUCTURE.md`, `CLAUDE.md`.

- [ ] **Step 1: `API.md`**, раздел `apps.users` → «Profile» (`:391-404`): поле `settings_patch` — JSON-объект, слияние верхнего уровня, `null`/`[]` удаляют ключ, белый список — `sidebar_hidden` (шаблон id, до 200, без повторов), вместе с `settings` — 400, под блокировкой строки, без кадровой синхронизации.
- [ ] **Step 2: `STRUCTURE.md`**: `components/profile/sidebarPrefs.ts` (видимость пунктов сайдбара), сторож `app/routing/__tests__/routeShell.test.ts`.
- [ ] **Step 3: `CLAUDE.md`**, раздел «Frontend», после абзаца «Два вида интерфейса» — одна фраза по спеке §2.4 п.3.
- [ ] **Step 4: AC.** Из корня: `grep -c "settings_patch" API.md` и `grep -c "sidebar_hidden" API.md` — больше 0; `grep -c "sidebarPrefs" STRUCTURE.md` и `grep -c "routeShell" STRUCTURE.md` — каждый больше 0 (два отдельных запуска: общий `\|` нашёл бы и одно слово); `grep -c "ROUTE_SHELL_EXEMPT" CLAUDE.md`, `grep -c "sidebar_hidden" CLAUDE.md` — больше 0.
- [ ] **Step 5: Commit** (контроллер): три документа + `Plans.md` (`cc:完了` у R5.2a, R5.2b, R5.2c, R5.3 и хеши R5.0…R5.3; у R5.4 — `cc:完了` без хеша).
  ```
  docs: волна 5 — API.md, STRUCTURE.md и CLAUDE.md о settings_patch, «Настроить меню» и стороже оболочки маршрутов

  К-2: <таблица «маршрут → есть / нет» или ссылка на неё>.

  Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
  ```
