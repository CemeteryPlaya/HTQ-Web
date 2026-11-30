# Доработки по ревью — волна 1 (быстрые): план реализации

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Пункты 2, 5, 6, 8, 10, 11, 14 дизайна: задача в календаре открывает карточку на доске, полная история встреч — вкладка `/conference?tab=history`, «Файлы отдела» на подложке `bg-page`, верхняя полоса прокрутки у доски, таблицы задач и Гантов, карточка человека при наведении на аватар, кнопка «+ Общая задача» на доске (то же окно, что Ctrl+K), вёрстка «Проектов» на 390/1024/1280 px.

**Architecture:** Почти всё — фронт (React 18 + Vite + TanStack Query + shadcn/Radix). Бэкенд — две функции интерфейсов (`hr.interface.people_cards`, `users.interface.avatar_urls`) и три поля в ответе `GET tasks/v1/people?ids=`; новых ручек и миграций нет. Работа делится на две полосы исполнителей A и B с непересекающимися наборами файлов; коммит на задачу делает контроллер списком файлов задачи.

**Tech Stack:** React/TS, vitest + @testing-library/react (+ `userEvent`), Django 5.2.7 + pytest-django (Python 3.14, корневой `.venv`, Postgres `:55432`).

**Источники и старшинство:** [дизайн](2026-11-30-review-fixes-design.md) (решения владельца 30.11) → [спека волны](2026-11-30-review-fixes-wave1-spec.md) (ред. 7, оценка 7.8; номера строк сверены с `sanzhar` @ `b64433bf`) → этот план. Где план кратко пересказывает поведение, действует текст спеки — ссылки вида «спека §2.5 п.7» ведут туда. Этот файл заменяет черновик плана от 30.11 (`taskLinks.ts`, `top-scrollbar.tsx`, `scrollRef`, `?user=`, ключ `['tasks','people',ids]` и прочее из черновика сняты, см. спека §3). Пути файлов плана проверены по дереву 30.11: все изменяемые и «гоняемые» файлы существуют; новые — `components/ui/dual-scroll.tsx`, `components/people/PersonHoverCard.tsx`, `components/conference/ConferenceHistoryList.tsx`, `lib/tasks/createTaskDialog.ts` и тест-файлы, помеченные «новый» (каталогов `components/people/` и `components/ui/__tests__/` ещё нет).

**Отступления от спеки (два):**

**1. Пункт 10 разделён на две задачи** (по требованию разделения на полосы): пункт 10 (спека R1.5 — один коммит) разделён на две задачи с отдельными коммитами:
- **R1.5a — данные карточки человека, полоса A**: бэкенд `people?ids=` и `API.md` (весь pytest волны — только у A) плюс фронтовый контракт данных, не делящий файлов с цепочкой B: портал в kit `hover-card.tsx` (спека §2.5 п.6), `avatarSources` и `srcSet` у `UserAvatar` (п.8а), тип `PersonCard`, `peopleApi.card`, `cardKeys.personCard` (п.7 «Тип и запрос»), `CreateRoomPayload` без `as any` (п.9). Критерии: AC-1…AC-7а, AC-14 (часть `media.test.ts`), AC-16, AC-19.
- **R1.5b — карточка в интерфейсе, полоса B**: `PersonHoverCard` и его места (`HRTasks.tsx` делит файл с R1.4, словари — с R1.6 и R1.7). Критерии: AC-8, AC-8а, AC-9…AC-13, AC-14 (часть `PersonHoverCard.test.tsx`), AC-14а, AC-15, AC-15а, AC-17, AC-18. **AC-16 и часть AC-14 (`media.test.ts`) закрывает R1.5a, не R1.5b.**

Поведение и критерии приёмки — ровно те, что у R1.5 в спеке. R1.5b импортирует код R1.5a (`peopleApi.card`, `PersonCard`, портал, `avatarSources`, `CreateRoomPayload`), поэтому начинается только после коммита R1.5a; запрос в тестах R1.5b замокан, живые данные — после обоих коммитов (проверка контроллера после коммита R1.5b, вне DoD — см. G-«Проверки в браузере»). Зачем так, а не весь фронт п.10 в B: иначе полоса B (R1.4 + весь п.10 + R1.6 + R1.7) была бы почти вдвое тяжелее A; контрактный слой ни одного файла с B не делит.

**2. `cc:完了` у задач с проверкой в браузере — после проверки, а не перед коммитом.** Спека G-15 велит контроллеру ставить `cc:完了` перед коммитом задачи. Но у R1.1 (длинный заголовок в ячейке, спека §2.1 п.2), R1.4 (§2.4 AC-11) и R1.7 (§2.7 AC-1…AC-5) проверка в браузере входит в DoD, а смотреть её осмысленно только на закоммиченном коде (стенд с Vite HMR показывает всё рабочее дерево, в том числе незакоммиченные правки другой полосы). Поэтому у этих трёх задач коммит идёт со статусом `cc:WIP`, контроллер проверяет в браузере в названной точке (G-«Проверки в браузере») и только потом ставит `cc:完了 [<коммит>]`; эта правка `Plans.md` уходит в ближайший следующий коммит волны (самое позднее — в коммит R1.8). У остальных задач — как в спеке: `cc:完了` перед коммитом.

---

## Полосы исполнителей

Worktree нет, дерево общее, поэтому полосы разведены **по файлам**: ни один файл (ни код, ни тест, ни словарь, ни документ) не правится обеими полосами. `Plans.md` не правит ни одна полоса — его ведёт контроллер (спека G-15). Тест-файлы «без правок, но гоняются» правкой не считаются (например, `RadixLayerStack.test.tsx` гоняют обе полосы).

| Полоса | Задачи (порядок исполнения) | Размер | Почему так |
|---|---|---|---|
| **A** | R1.5a → R1.1 → R1.2 → R1.3 → R1.8 | L + M + M + XS + XS | Весь бэкенд и pytest (R1.5a) и контрактный слой п.10. R1.5a — первой: её ждёт R1.5b полосы B. Внутри R1.5a фронтовые шаги идут до бэкенда, чтобы Docker Desktop успел подняться к первому pytest. Календарь, конференция, «Файлы отдела» ни одного файла с B не делят. R1.8 (`STRUCTURE.md`) — последней, после R1.7 полосы B |
| **B** | R1.4 → R1.5b → R1.6 → R1.7 | M + M + L + S | Цепочка общих файлов спеки: `pages/hr/HRTasks.tsx` (R1.4, R1.5b) и словари `frontend/public/locales/{ru,en}/translation.json` (R1.5b, R1.6, R1.7). Внутри цепочки следующая задача начинает правку только после коммита предыдущей; R1.5b — ещё и после `cc:完了` у R1.4 (AC-11 в браузере). pytest не запускает |

Ни одну задачу B нельзя отдать A: любая из четырёх делит файл с соседней по цепочке. Баланс выровнен переносом контрактного слоя п.10 в A.

**Межполосные зависимости и точки контроллера:**
- R1.5b (B) ждёт коммита R1.5a (A) — импортирует её код — и `cc:完了` у R1.4, то есть проверки AC-11 в браузере (она смотрит `/tasks/list`, а R1.5b меняет там колонки). Пока B делает R1.4, A успевает R1.5a.
- R1.8 (A) ждёт коммита R1.7 (B), `cc:完了` у R1.1 и R1.7 (проверки в браузере пройдены) и полной проверки контроллера.

Других нет.

**Файлы полосы A** (правка или создание):
- R1.5a: `backend/apps/hr/interface.py`, `backend/apps/users/interface.py`, `backend/apps/tasks/services/people.py`, `backend/apps/hr/tests/test_interface_people_cards.py` (новый), `backend/apps/users/tests/test_interface_avatar_urls.py` (новый), `backend/apps/tasks/tests/test_people.py`, `API.md`; `frontend/src/components/ui/hover-card.tsx`, `frontend/src/lib/media.ts`, `frontend/src/components/ui/UserAvatar.tsx`, `frontend/src/features/tasks/board/card/types.ts`, `frontend/src/features/tasks/board/card/api.ts`, `frontend/src/features/messenger/types.ts`, `frontend/src/features/messenger/MessengerPage.tsx`, `frontend/src/test/media.test.ts`, `frontend/src/features/tasks/board/card/__tests__/peopleApi.test.ts` (новый);
- R1.1: `frontend/src/components/calendar/CalendarWidget.tsx`, `frontend/src/features/tasks/board/boardRoutes.ts`, `frontend/src/features/tasks/board/profile/ProfileTasksWidget.tsx`, `frontend/src/components/calendar/__tests__/CalendarWidget.taskClick.test.tsx` (новый), `frontend/src/features/tasks/board/__tests__/boardRoutes.test.ts` (новый);
- R1.2: `frontend/src/pages/ConferencePage.tsx`, `frontend/src/components/conference/ConferenceHistoryList.tsx` (новый), `frontend/src/pages/conference/ConferenceHistory.tsx`, `frontend/src/pages/conference/ConferenceSessionDetail.tsx`, `frontend/src/components/profile/ProfileSidebar.tsx`, `frontend/src/pages/conference/__tests__/ConferenceHistory.test.tsx`, `frontend/src/components/conference/__tests__/ConferenceHistoryList.test.tsx` (новый), `frontend/src/pages/__tests__/ConferencePageCompanyContext.test.tsx`, `frontend/src/pages/__tests__/ConferencePageTabs.test.tsx` (новый), `frontend/src/components/profile/__tests__/ProfileSidebar.test.tsx` (`app/routing/lazyPages.ts` и `routeDefinitions.ts` не правятся — только сверяются tsc и гоняется `routeDefinitions.test.ts`);
- R1.3: `frontend/src/pages/DepartmentFiles.tsx`, `frontend/src/pages/__tests__/DepartmentFiles.test.tsx`;
- R1.8: `STRUCTURE.md`.

**Файлы полосы B** (правка или создание):
- R1.4: `frontend/src/components/ui/dual-scroll.tsx` (новый), `frontend/src/components/ui/table.tsx`, `frontend/src/features/tasks/board/BoardCanvas.tsx`, `frontend/src/pages/hr/HRTasks.tsx`, `frontend/src/components/tasks/GanttChart.tsx`, `frontend/src/components/tasks/ResourceGantt.tsx`, `frontend/src/components/ui/__tests__/dual-scroll.test.tsx` (новый), `frontend/src/components/tasks/__tests__/GanttScroll.test.tsx` (новый), `frontend/src/features/tasks/board/__tests__/BoardCanvas.test.tsx` (новый);
- R1.5b: `frontend/src/components/people/PersonHoverCard.tsx` (новый), `frontend/src/pages/hr/HRTasks.tsx`, `frontend/src/features/tasks/board/BoardCard.tsx`, `frontend/src/features/tasks/board/card/CardModal.tsx`, `frontend/src/features/tasks/board/card/ActivityFeed.tsx`, словари, `frontend/src/components/people/__tests__/PersonHoverCard.test.tsx` (новый), `frontend/src/features/tasks/board/card/__tests__/ActivityFeed.test.tsx` (новый), `frontend/src/features/tasks/board/__tests__/BoardCard.test.tsx`, `frontend/src/features/tasks/board/card/__tests__/CardModal.test.tsx`, `frontend/src/pages/hr/__tests__/HRTasks.test.tsx`;
- R1.6: `frontend/src/lib/tasks/createTaskDialog.ts` (новый), `frontend/src/components/Header.tsx`, `frontend/src/components/tasks/CreateTaskModal.tsx`, `frontend/src/features/tasks/board/BoardHeader.tsx`, `frontend/src/features/tasks/board/BoardsPage.tsx`, словари, `frontend/src/lib/tasks/createTaskDialog.test.tsx` (новый), `frontend/src/components/__tests__/Header.test.tsx`, `frontend/src/features/tasks/board/__tests__/BoardHeader.test.tsx` (новый), `frontend/src/features/tasks/board/__tests__/BoardsPage.test.tsx`, `frontend/src/components/tasks/__tests__/CreateTaskModal.defaults.test.tsx` (новый);
- R1.7: `frontend/src/pages/hr/HRProjects.tsx`, словари, `frontend/src/pages/hr/__tests__/HRProjectsLink.test.tsx`;
- словари (R1.5b → R1.6 → R1.7): `frontend/public/locales/ru/translation.json`, `frontend/public/locales/en/translation.json`.

Пересечений между полосами нет (сверено по спискам: `boardRoutes.ts` — только A, `BoardsPage.tsx`/`BoardsPage.test.tsx` — только B; `ProfileSidebar.tsx` — A, `Header.tsx` — B; `UserAvatar.tsx`, `hover-card.tsx`, `card/types.ts`, `card/api.ts` — только A, B их лишь импортирует; `HRTasks.tsx` и словари — только B). Внутри B общие файлы идут строго по цепочке.

---

## Global Constraints

Полный текст — спека §1 (G-1…G-17); здесь — то, что исполнитель проверяет сам.

- **G-1 Вид.** `/bpp`, `/tender`, `/supplier`, `/signoff`, `/contracts` не меняются. Kit (`components/ui/*`) — без смены базовых классов; допустимы только: необязательный проп `containerRef` у `Table`, `Portal` в `hover-card.tsx` (у него нет потребителей), `srcSet` у `UserAvatar` для `size > 32` (для 24 и 32 px — прежний).
- **G-2 Изоляция.** Межаппочный доступ — только `apps.<x>.interface` (сторож `apps/core/tests/test_app_isolation.py`). Новых ручек нет; если появится — под `api_view(module=…, level=…)` с явным `level=` (сторож `apps/access/tests/test_gate.py`).
- **G-3, G-4.** Новых записей в `localStorage` и миграций нет. Понадобилась миграция или новая npm-зависимость (в т.ч. zustand, новый пакет Radix) — стоп и вопрос (G-9).
- **G-5 Подмены.** Только `htqweb/fallback.py::fallback(site, value, reason=…, expected=…, exc=…)`; `site` — литерал. Голый `except Exception` с подменой не писать; недостижимую подмену не заводить (для `users` её нет).
- **G-6 Тексты.** `t('ключ', 'русский текст по умолчанию')`, ключи — в `ru` и `en`. Словари правит только полоса B (R1.5b → R1.6 → R1.7 строго по очереди). Полоса A новых ключей не заводит и словари не трогает; неиспользуемые после R1.2 ключи остаются.
- **G-7, G-8.** Сетка с колонками от брейкпоинта — с `grid-cols-1`. `Table` на телефоне — список карточек только при 3–9 колонках: `HRTasks` после правок — не больше 9.
- **G-10 tsc.** `cd frontend && npx tsc --noEmit -p tsconfig.app.json` (не `tsconfig.json`). База на `b64433bf` — **141 ошибка**; R1.0 перезамеряет и сохраняет полный вывод. Исполнитель сверяет **по файлам своей задачи** (G-15): `npx tsc --noEmit -p tsconfig.app.json 2>&1 | grep -E '<пути файлов задачи>'` — ошибок не больше, чем до правки. База: для задач полосы A — вывод R1.0 (их файлы до них не трогает никто); для R1.4 — вывод R1.0; для R1.5b — вывод, снятый контроллером после **более позднего** из двух коммитов R1.4 и R1.5a (они идут в разных полосах и коммитятся в любом порядке, а R1.5b стартует только после обоих); для R1.6 — после коммита R1.5b; для R1.7 — после коммита R1.6.
- **G-11 pytest.** Только полоса A: `cd backend && ../.venv/Scripts/python.exe -m pytest <файлы> -q`, Postgres `:55432` — `docker compose -f docker-compose.test-local.yml up -d db` (Docker Desktop запускается — дождаться `docker info`). Два pytest одновременно не запускать. Замер числа запросов — после прогревочного вызова (кэш `ServiceStatus` 5 с), как `apps/users/tests/test_interface.py:124-132`.
- **G-12 Git.** Ветки, worktree, `git add/commit/stash/reset/checkout` — нельзя; коммитит контроллер. Сообщение коммита оканчивается `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- **G-13 Известные падения vitest** — ровно то, что замерил R1.0 (список в его коммите). Любое другое падение — своё. Тесты Т-2 (`src/components/hr/__tests__/CardT2SectionDialog.test.tsx`, `src/components/hr/__tests__/EmployeeFormDialog.test.tsx`) исключены из CI (`frontend/ci-known-failures.txt`), поэтому задачи, правящие словари (R1.5b, R1.6, R1.7), гоняют их явно вместе со сторожем `src/lib/i18n/__tests__/translationKeys.test.ts`. Снятие строк из `ci-known-failures.txt` — не эта волна.
- **G-14.** Тесты, трогающие хранилище окна создания, в `afterEach` зовут `closeCreateTask()`.
- **G-15 Проверки в общем дереве.** vitest — **поимённо по тест-файлам задачи** (списки ниже), не каталогом. tsc и eslint — по файлам задачи. Полные tsc / vitest / eslint / `npm run build` — у контроллера в точке без чужих незакоммиченных правок (после коммита последней из параллельно идущих задач и перед R1.8). Коммит задачи контроллер собирает строго по её списку файлов плюс `Plans.md` (`git add <пути>`, не `-A`). Статус в `Plans.md`: `cc:WIP` на старте; `cc:完了` перед коммитом — у задач без проверки в браузере, после проверки — у R1.1, R1.4, R1.7 (отступление 2).
- **G-16 eslint.** Перед сдачей: `cd frontend && npx eslint -c eslint.ci.config.js <файлы задачи, включая тест-файлы>` — **0 ошибок**, новых предупреждений `react-hooks/*` в своём коде нет (`rules-of-hooks` в `src/` — ошибка, `exhaustive-deps` — повод поправить).
- **G-17 Таймеры.** Где тест ждёт задержку и потом ответ замоканного запроса — `vi.useFakeTimers({ shouldAdvanceTime: true })` (образец `src/features/bpp/bank/ReconResult.test.tsx:289`) или `await vi.advanceTimersByTimeAsync(…)`; после теста — `vi.useRealTimers()`.
- **Проверки в браузере** (скриншоты, ширины окна, Chrome на Windows) делает **контроллер**, исполнитель их не делает. Шаги помечены «(контроллер)» и стоят в задаче **после** шага коммита — в том порядке, в каком выполняются. Точки и статусы (отступление 2):

  | Задача | Что | Когда | Статус |
  |---|---|---|---|
  | R1.1 | длинный заголовок задачи в узкой ячейке месяца не выходит за край (спека §2.1 п.2) | после коммита R1.1, до R1.8 | коммит — `cc:WIP`; `cc:完了` — после проверки; R1.8 ждёт его |
  | R1.4 | AC-11: верхняя полоса доски и `/tasks/list` | после коммита R1.4, **до старта R1.5b** | коммит — `cc:WIP`; `cc:完了` — после проверки; R1.5b ждёт его |
  | R1.7 | AC-1…AC-5 на 390/1024/1280 px | после коммита R1.7, **до R1.8** | коммит — `cc:WIP`; `cc:完了` — после проверки; R1.8 ждёт его |
  | R1.5b | живые данные карточки (должность, отдел, аватар 96 px, «Написать» → чат) | после коммита R1.5b, до R1.8 | **не входит в DoD** (спека: DoD R1.5 — pytest и vitest); `cc:完了` — перед коммитом, как обычно |

  Проверка не прошла — контроллер возвращает задачу её полосе: исправление только в файлах этой задачи, отдельный коммит `fix(<область>): …`, повтор проверки, затем `cc:完了`. Следующая по цепочке задача (R1.5b после R1.4, R1.8 после R1.1 и R1.7) до этого не стартует.

## Review Focus

Полный список — спека §4. Каждый пункт закреплён тестом:

1. **Всплытие.** Клик/двойной клик по ссылке-задаче в ячейке календаря не открывает окно дня и создание события, двойной клик — на смонтированном виджете (R1.1 AC-1, AC-2). Клик, нажатие и Enter внутри портала hover-card не доходят до строки `HRTasks`, карточки доски и не закрывают окно задачи (R1.5b AC-11, AC-13).
2. **Портал.** Содержимое hover-card — не DOM-потомок строки/карточки/`DialogContent` (портал — R1.5a, проверка — R1.5b AC-12); при перетаскивании карточка закрыта (R1.5b AC-14а).
3. **Старые адреса.** `/conference/history` → `/conference?tab=history`; `/conference/history/:id` работает (R1.2 AC-4). Перемонтирование вкладки не откатывает страницу (AC-1а); «Сегодня / Идут сейчас» не теряют тестов (AC-6).
4. **Голый домен.** Вкладка истории без контекста компании ничего не грузит (R1.2 AC-5); `?ids=` без компании не ходит в кадры (R1.5a AC-7а).
5. **Переполнение.** Нет переполнения или `target === null` — полосы нет; дети, их состав и `bar` наблюдаются; пределы двух полос равны; синхронизация без петли и без залипания на упоре (R1.4 AC-1…AC-7). Ганты «пусто ↔ данные» без нарушения порядка хуков (AC-10).
6. **Человек без кадров.** `hr` выключен, уволенный/удалённый, без карточки, ушёл из компании, `position: null` — без ошибки и без «null»; без «Написать» для себя и без `messenger:write` (R1.5a AC-2, AC-5, AC-6; R1.5b AC-9, AC-10). Превью 96 px, а не растянутый `thumb_32` (R1.5a AC-14 `avatarSources`, R1.5b AC-14 пропсы `UserAvatar`).
7. **Закрытый триггер ничего не требует.** Без `QueryClientProvider`/роутера; `BoardCard.test.tsx` остаётся на голом `render()` (R1.5b AC-8а, AC-18).
8. **9 колонок и имена текстом** в `HRTasks`, `sr-only` в карточке доски и окне (R1.5b AC-15, AC-15а).
9. **Повторные открытия окна создания.** Стабильный снимок (R1.6 AC-1а), Ctrl+K в поле и при открытом окне, уход со страницы, подстановки разных досок, зависимые поля, роудмап без проекта, вторая задача подряд с той же доски (R1.6 AC-2…AC-15, AC-13а, AC-13б).
10. **Ширины 390/1024/1280** у «Проектов» и положительная проверка подсказки (R1.7 AC-1…AC-6).
11. **Параллельные правки в общем дереве.** Падение или рост ошибок tsc в файле соседнего незакоммиченного пункта не засчитывается своему; полная проверка — у контроллера (G-15).
12. **Правила хуков** у нового хук-кода (callback-ref Гантов до раннего `return`, `useSyncExternalStore`, внутренний `PersonCardBody`) — eslint по конфигу CI (G-16).

---

### Task R1.0: Базовая линия и фаза R1 (контроллер)

**Lane:** контроллер. **Depends:** —. Спека, таблица Phase R1, строка R1.0.

- [ ] **Step 1: tsc.** `cd frontend && npx tsc --noEmit -p tsconfig.app.json > <scratchpad>/tsc-base.txt 2>&1; grep -c "error TS" <scratchpad>/tsc-base.txt` — ожидается 141. Полный вывод сохранить для сверки по файлам (G-15).
- [ ] **Step 2: vitest.** `npx vitest run` целиком — поимённый список падающих тестов (ожидание: Т-2 и `uxContract` на `b64433bf` проходят; записывается то, что есть).
- [ ] **Step 3: eslint.** `npx eslint . -c eslint.ci.config.js` — 0 ошибок (как CI); минимум по DoD — 0 ошибок на существующих файлах волны (спека G-16 перечисляет 17).
- [ ] **Step 4: сборка.** `npm run build` — проходит, бюджет бандла (`scripts/check-bundle-size.mjs`) не превышен; записать запас.
- [ ] **Step 5: Commit** (отдельный, первый в волне, до старта R1.1–R1.5a и R1.4): `Plans.md` (фаза R1 уже внесена планировщиком; контроллер дописывает числа базы в строку R1.0), `docs/plans/2026-11-30-review-fixes-design.md`, `docs/plans/2026-11-30-review-fixes-wave1-spec.md`, `docs/plans/2026-11-30-review-fixes-wave1-plan.md` (этот файл; черновик заменён им, пометка «не исполнять» не нужна).
  ```
  docs(plans): волна 1 доработок по ревью — дизайн, спека, план, фаза R1

  База: tsc <N> ошибок; vitest — падают: <список или «нет»>; eslint 0; build ok, запас бюджета <X> %.

  Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
  ```

---

### Task R1.5a: Данные карточки человека — `people?ids=`, портал, превью аватара, контракт `createRoom` (п.10, часть 1) `[tdd:required]`

**Lane:** A (первая задача полосы; единственный pytest волны). **Depends:** R1.0. Спека §2.5 п.1–6, 7 («Тип и запрос»), 8а, 9; AC-1…AC-7а, AC-14 (`media.test.ts`), AC-16, AC-19.

**Files:**
- Modify: `frontend/src/components/ui/hover-card.tsx` — `HoverCardPrimitive.Content` в `HoverCardPrimitive.Portal` (как `popover.tsx`), классы и пропсы прежние.
- Modify: `frontend/src/lib/media.ts` — новая `avatarSources`; `frontend/src/components/ui/UserAvatar.tsx:57-63` — `src`/`srcSet` через неё.
- Modify: `frontend/src/features/tasks/board/card/types.ts` — тип `PersonCard` рядом с `PersonOption` (`:84-89`, сам `PersonOption` не меняется).
- Modify: `frontend/src/features/tasks/board/card/api.ts` — `peopleApi.card` рядом с `peopleApi.search` (`:95-98`), `cardKeys.personCard` в `cardKeys` (`:101-110`).
- Modify: `frontend/src/features/messenger/types.ts:90-96` — `CreateRoomPayload`; `frontend/src/features/messenger/MessengerPage.tsx:1451-1455` — вызов `createRoom` без `as any` (локальный тип данных мутации `{room_type, member_user_ids, title}` на `:1441` и вызовы `mutate` на `:1920`, `:2033`, `:2190` остаются).
- Modify: `backend/apps/hr/interface.py` — `people_cards`; `backend/apps/users/interface.py` — `avatar_urls`; `backend/apps/tasks/services/people.py` — `by_ids` (`:28-33`), `_out` (`:45-50`) не меняет ключи поиска.
- Modify: `API.md:578` — строка `/api/tasks/v1/people`.
- Create tests: `frontend/src/features/tasks/board/card/__tests__/peopleApi.test.ts`, `backend/apps/hr/tests/test_interface_people_cards.py`, `backend/apps/users/tests/test_interface_avatar_urls.py`.
- Modify tests: `frontend/src/test/media.test.ts`, `backend/apps/tasks/tests/test_people.py`.
- Run-only: `frontend/src/components/__tests__/RadixLayerStack.test.tsx`, `frontend/src/features/messenger/roomDeepLink.test.tsx`, `backend/apps/core/tests/test_app_isolation.py`, `backend/apps/access/tests/test_gate.py`.
- Не трогать: `PersonOption`, `avatarSrcSet`, `pickAvatarVariant` и их тесты, `users.interface.get_users_brief`, `hydration.user_avatar`, словари.

**Interfaces:**
- `avatarSources(fileId: string, size: AvatarSize): { src: string; srcSet: string }` в `lib/media.ts` — `src = mediaUrl(fileId, pickAvatarVariant(size))`; `srcSet = \`${mediaUrl(fileId, v(size))} 1x, ${mediaUrl(fileId, v(size * 2))} 2x\``, где `v(px)`: ≤ 32 → `thumb_32`, ≤ 96 → `thumb_96`, иначе `thumb_256` (порог `pickAvatarVariant` при DPR 1). Для 24/32 px — прежнее `thumb_32 1x, thumb_96 2x`.
- `type PersonCard = PersonOption & { avatar_url: string | null; position: string | null; department: string | null }`.
- `peopleApi.card(id: number): Promise<PersonCard | null>` — `api.get<PersonCard[]>(path('people'), { params: { ids: String(id) } })`, первый элемент или `null`. `cardKeys.personCard(id)` = `['tasks', 'person-card', id] as const` (не под префиксом поиска `['tasks', 'people', query]`).
- `CreateRoomPayload` = `{ room_type: 'direct' | 'group' | 'secret'; participant_ids: number[]; name?: string | null; is_e2ee?: boolean; avatar_url?: string | null }` — без `member_user_ids` и `title` (серверный `RoomCreateRequest`, `messenger/schemas.py:15-27`).
- `hr.interface.people_cards(user_ids: Iterable[int]) -> dict[int, dict]` → `{user_id: {"position_title": str, "department_name": str}}`. Первая строка `require_service("hr")`; пустой вход — `{}` без запроса к `Employee`; только `is_deleted=False, status=EmployeeStatus.ACTIVE`; одна выборка `Employee.objects.select_related("position", "department").filter(user_id__in=…)`.
- `users.interface.avatar_urls(user_ids: Iterable[int]) -> dict[int, str]` — непустые `User.avatar_url` как есть, одной выборкой, первая строка `require_service("users")`. `get_users_brief` не расширяется.
- `people.by_ids` → каждый объект дополнен `"avatar_url": str | None`, `"position": str | None`, `"department": str | None`. Порядок: `get_users_brief` (выключенный `users` — 503, как сейчас) → `_members` → `users.avatar_urls(ids)` без подмены → кадры: если `current_company_or_none()` пуст — `position`/`department` = `None` без вызова и без журнала; иначе `hr.people_cards(ids)` в `try` / `except ServiceDisabled as exc: cards = fallback("tasks.people.hr_cards_unavailable", {}, reason="кадры выключены — без должности и отдела", expected=True, exc=exc)`. Прочие исключения не глушатся. Поиск `?query=` — прежние четыре ключа `{id, full_name, email, username}`.

Фронт (без Docker):

- [ ] **Step 1: `test/media.test.ts` (дописать).** `describe('avatarSources')`: `it('48 px — thumb_96 в src и обоих srcSet')` (DPR 1: `src` оканчивается `/thumb_96`, `srcSet === '/api/media/v1/files/<id>/thumb_96 1x, /api/media/v1/files/<id>/thumb_96 2x'`); `it('24 и 32 px — прежний srcSet')` (`…/thumb_32 1x, …/thumb_96 2x`); `it('64 px — thumb_96 1x, thumb_256 2x')`; `it('при DPR 2 src для 48 — thumb_96, srcSet от DPR не зависит')` (AC-14). Существующие проверки `pickAvatarVariant` (`:79-84`) не меняются.
- [ ] **Step 2: `peopleApi.test.ts` (новый).** HTTP-клиент замокан, как в `card/__tests__/CardModal.test.tsx:25-26` (`const api = vi.hoisted(…)`, `vi.mock('@/api/client', () => ({ default: api }))`). `it('card(7) спрашивает people с ids=7')` — `api.get` вызван с путём, оканчивающимся на `people`, и `{ params: { ids: '7' } }`; `it('пустой ответ → null')`; `it('один человек → он')`; `it('ключ карточки человека не под ключом поиска')` — `cardKeys.personCard(7)` равен `['tasks', 'person-card', 7]`, `cardKeys.people('x')[1] === 'people'` (AC-16).
- [ ] **Step 3: FAIL.** `cd frontend && npx vitest run src/test/media.test.ts src/features/tasks/board/card/__tests__/peopleApi.test.ts`.
- [ ] **Step 4: Реализация фронта** по Interfaces: `avatarSources`, `UserAvatar` через неё, `PersonCard`, `peopleApi.card`, `cardKeys.personCard`, портал в `hover-card.tsx`, `CreateRoomPayload` и вызов без `as any`.
- [ ] **Step 5: PASS фронта.** `npx vitest run src/test/media.test.ts src/features/tasks/board/card/__tests__/peopleApi.test.ts src/components/__tests__/RadixLayerStack.test.tsx src/features/messenger/roomDeepLink.test.tsx` — зелёные.
- [ ] **Step 6: tsc и eslint фронта.** `npx tsc --noEmit -p tsconfig.app.json 2>&1 | grep -E 'hover-card|UserAvatar|lib/media|card/types|card/api|messenger/types|MessengerPage'` — не больше базы R1.0 (удаление `as any` не должно поднять ошибок); `npx eslint -c eslint.ci.config.js src/components/ui/hover-card.tsx src/lib/media.ts src/components/ui/UserAvatar.tsx src/features/tasks/board/card/types.ts src/features/tasks/board/card/api.ts src/features/messenger/types.ts src/features/messenger/MessengerPage.tsx src/test/media.test.ts src/features/tasks/board/card/__tests__/peopleApi.test.ts` — 0 ошибок.

Бэкенд:

- [ ] **Step 7:** `docker info` проходит; `docker compose -f docker-compose.test-local.yml up -d db` (Postgres `:55432`).
- [ ] **Step 8: `test_interface_people_cards.py`.** Фикстуру `department` из `apps/hr/tests/conftest.py` **не брать**: это «Строительство» (`path="build"`, `conftest.py:41-42`), а AC-1 ждёт отдел «ИТ». В файле — свои объекты: `it = Department.objects.create(name="ИТ", path="pc_it")`, `eng = Position.objects.create(title="Инженер", department=it, weight=10)`; карточка — помощником, как `_employee` в `apps/hr/tests/test_interface_employees_brief.py:14-17` (`Employee.objects.create(last_name=…, first_name=…, email=…, department=…, position=…, hire_date=date(2024, 1, 9), user_id=…)`), `user_id` — литералы теста (например, 8101, 8102, 8103: в этом файле других карточек нет).
  - `test_people_cards_returns_position_and_department` — карточка с должностью «Инженер», отделом «ИТ», `user_id=8101` → `{8101: {"position_title": "Инженер", "department_name": "ИТ"}}` (AC-1).
  - `test_people_cards_skips_inactive_and_unknown` — мягко удалённая, `TERMINATED` и несуществующий id — нет ключей (AC-2).
  - `test_people_cards_single_query` — прогревочный вызов, затем `django_assert_num_queries(1)` на трёх id; пустой список после прогрева — `django_assert_num_queries(0)` (AC-3).
- [ ] **Step 9: `test_interface_avatar_urls.py`:**
  - `test_avatar_urls_skips_empty` — `""` и `None` не попадают; `/api/media/v1/files/<uuid>` и старая строка — как есть (AC-4).
  - `test_avatar_urls_single_query` — после прогрева `users` одна выборка на три id (AC-4).
- [ ] **Step 10: `test_people.py` (дописать).** Помощники файла: `_user`, `as_user(EMP_IT)`, `companies.grant_membership(COMPANY, …)`, `BASE`, `COMPANY`. **`make_org()` в новых тестах не звать**: он заводит кадровые карточки на фиксированные `user_id` 7 и 701–709 (`org_fixtures.py:39-48`, `:83-90`), `Employee.user_id` уникален (`hr/models.py:200`), а `_user(...)` получает автоинкрементный pk, и последовательность между тестами не сбрасывается. Совпади pk с одним из этих чисел — `test_ids_carry_position_department_avatar` упал бы `IntegrityError` на своей карточке, а `test_ids_without_hr_card` получил бы чужую «ИТ (канбан)» вместо `None`, и падение зависело бы от порядка тестов. Без `make_org` в схеме нет ни одной кадровой карточки, кроме заведённых самим тестом: `as_user(EMP_IT)` → `helpers.auth()` → `_ensure_company_and_roles()` заводит только компанию и роли (`helpers.py:71-129`), карточек не создаёт. Свои отдел и должность тест заводит сам (`Department(name="ИТ", path="pp_it")`, `Position(title="Инженер", …)`), карточку — с `user_id=<pk учётки теста>`.
  - `test_ids_carry_position_department_avatar` — учётка с `avatar_url="/api/media/v1/files/<uuid>"`, членство в `COMPANY`, кадровая карточка «Инженер»/«ИТ» → в ответе `?ids=<pk>` `avatar_url`, `position == "Инженер"`, `department == "ИТ"` (AC-5).
  - `test_query_search_shape_unchanged` — поиск `?query=Ерлан` отдаёт объекты ровно с ключами `{id, full_name, email, username}` (AC-5).
  - `test_ids_without_hr_card` — учётка-участник без карточки → `position is None`, `department is None`, человек в ответе (AC-5).
  - `test_ids_work_when_hr_disabled` — `ServiceStatus.objects.update_or_create(app_label="hr", defaults={"enabled": False})` (как `apps/tasks/tests/test_hydration.py:135-139`) → 200, `position`/`department` = `None`, `full_name` на месте (AC-6).
  - `test_ids_without_company_context_skip_hr` (AC-7а) — запрос суперпользователя **без** `X-HTQ-Company`: `as_user()`/`auth()` для него не годятся — они всегда добавляют заголовок компании. Вместо них `Client().get(f"{BASE}/people", {"ids": str(user.pk)}, HTTP_AUTHORIZATION=f"Bearer {token(is_superuser=True)}")` (`token` — из `.helpers`): `api_view` сверяет claim `company` только при компании адреса (`htqweb/http.py:176-177`), а гейт модуля суперпользователя пропускает. Шпион — на модуле: `monkeypatch.setattr("apps.hr.interface.people_cards", spy)`. Это работает, только если `people.py` обращается к функции через модуль (`from apps.hr import interface as hr` … `hr.people_cards(ids)`, как уже `users.get_users_brief`), а не через `from apps.hr.interface import people_cards` — так и реализовать (Step 12). Ожидание: 200, `spy` не вызван, `position`/`department` = `None`, `full_name` на месте.
- [ ] **Step 11: FAIL.** `cd backend && ../.venv/Scripts/python.exe -m pytest apps/hr/tests/test_interface_people_cards.py apps/users/tests/test_interface_avatar_urls.py apps/tasks/tests/test_people.py -q`.
- [ ] **Step 12: Реализация бэкенда** по Interfaces. В `people.py` импорты модулями: `from apps.hr import interface as hr`, `from apps.core.services import ServiceDisabled`, `from htqweb.fallback import fallback`; вызовы — `users.avatar_urls(...)`, `hr.people_cards(...)` (иначе шпион Step 10 не подменит функцию). `API.md:578`: у `?ids=` строка `{id, full_name, email, username, avatar_url, position, department}` (последние три — только у `?ids=`; `position`/`department` — `null` без кадровой карточки, при выключенных кадрах и без контекста компании); у поиска — прежняя (AC-19).
- [ ] **Step 13: PASS бэкенда.** Команда Step 11 — зелёная; затем отдельным запуском `../.venv/Scripts/python.exe -m pytest apps/core/tests/test_app_isolation.py apps/access/tests/test_gate.py -q` — зелёные (AC-7). Два pytest одновременно не запускать.
- [ ] **Step 14: Commit** (контроллер, файлы задачи + `Plans.md`):
  ```
  feat(tasks): данные карточки человека — people?ids= с аватаром, должностью и отделом

  hr.people_cards, users.avatar_urls; на фронте — PersonCard, peopleApi.card,
  avatarSources (превью 96 px для 48 px), портал hover-card, CreateRoomPayload
  по серверной схеме без as any.

  Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
  ```

---

### Task R1.1: Задача в календаре открывает карточку на доске (п.2) `[tdd:required]`

**Lane:** A. **Depends:** R1.0. Спека §2.1.

**Files:**
- Modify: `frontend/src/features/tasks/board/boardRoutes.ts` — новый `cardUrl`.
- Modify: `frontend/src/features/tasks/board/profile/ProfileTasksWidget.tsx:36` — строка адреса → `cardUrl(card.id)` (адрес не меняется).
- Modify: `frontend/src/components/calendar/CalendarWidget.tsx` — плашка задачи в ячейке месяца (`:343-362`), обработчики ячейки (`:291-301`), задача в режиме «Лента» (`:589-617`), строка задачи в окне дня (`:815-845`).
- Create tests: `frontend/src/components/calendar/__tests__/CalendarWidget.taskClick.test.tsx`, `frontend/src/features/tasks/board/__tests__/boardRoutes.test.ts`.
- Run-only tests: `frontend/src/features/tasks/board/__tests__/ProfileTasksWidget.test.tsx`, `frontend/src/features/tasks/board/__tests__/OpenOnBoardButton.test.tsx`, `frontend/src/features/tasks/board/__tests__/boardLogic.test.ts`, `frontend/src/features/tasks/board/__tests__/TasksHome.test.tsx`, `frontend/src/features/tasks/board/__tests__/TasksTablePage.test.tsx`.

**Interfaces:**
- Produces: `export function cardUrl(taskId: number): string` в `boardRoutes.ts` → `` `/tasks/board?card=${taskId}` ``. `boardUrl`/`taskBoardUrl` не меняются. Отдельного `lib/tasks/taskLinks.ts` нет.

- [ ] **Step 1: Тест `boardRoutes.test.ts`.** `describe('cardUrl')` → `it('ведёт на личную доску с окном карточки')`: `expect(cardUrl(42)).toBe('/tasks/board?card=42')` (AC-5).
- [ ] **Step 2: Тест виджета.** Подготовка — дословно спека §2.1 «Подготовка теста»: `renderWithProviders(<><CalendarWidget compact initialView="month" /><LocationProbe /></>, { route: '/myprofile' })` из `@/test/renderWithProviders` **без `<Routes>`**; `LocationProbe` пишет `useLocation()` в переменную теста; `vi.mock('@/api/calendar')` (`fetchCalendarTimeline` → `{tasks: [{id: 42, key: 'T-42', summary: 'Проверка', due_date: <сегодня ISO>, start_date: null}], events: []}`; `fetchProductionCalendar`, `fetchCalendarUserOptions`, `fetchCalendarEvents` → `[]`; `createCalendarEvent`, `updateCalendarEvent`, `deleteCalendarEvent`, `updateProductionDay`, `rsvpCalendarEvent` — `vi.fn()`); `vi.mock('@/api/hr')` (`fetchDepartments` → `[]`); `vi.mock('@/hooks/useActiveProfile')` → `{ activeProfile: { id: 1 }, isLoggedIn: true }`; `vi.mock('@/hooks/usePermissions')` → `{ can: () => false, atLeast: () => false }`; `vi.mock('@/lib/auth/companySwitch', importOriginal)` с `companyFromHost: () => 'htq'`. Тесты:
  - `it('клик по плашке задачи ведёт на /tasks/board?card=42 и не открывает окно дня')` — `await user.click(await screen.findByTitle('T-42: Проверка'))` → `location.pathname === '/tasks/board'`, `location.search === '?card=42'`, `queryByRole('dialog')` — `null` (AC-1).
  - `it('двойной клик по плашке не открывает создание события')` — `user.dblClick(плашка)` → формы создания нет, `плашка.isConnected === true`; контроль: `dblClick` по пустому месту той же ячейки открывает форму (AC-2).
  - `it('в окне дня задача — ссылка на карточку')` — клик по пустому месту ячейки сегодняшнего дня → в диалоге `getByRole('link', {name: /T-42/})` с `href="/tasks/board?card=42"` (AC-3).
  - `it('в режиме «Лента» задача — ссылка на карточку')` — рендер с `initialView="timeline"` → ссылка с тем же `href` (AC-4).
- [ ] **Step 3: FAIL.** `cd frontend && npx vitest run src/components/calendar/__tests__/CalendarWidget.taskClick.test.tsx src/features/tasks/board/__tests__/boardRoutes.test.ts` — падают.
- [ ] **Step 4: Реализация.** `cardUrl` в `boardRoutes.ts`; `ProfileTasksWidget` на `cardUrl`. В `CalendarWidget`: плашка, строка окна дня и карточка ленты — `<Link to={cardUrl(task.id)}>` с прежним текстом и видом; **ссылка блочная** — у плашки `block` вместе с прежними `truncate` и отступами, у строки окна дня и карточки ленты — `block` или прежний `flex` (спека §2.1 п.2). Оба обработчика ячейки (`onClick` `:293`, `onDoubleClick` `:297-301`) пропускают клики внутри ссылки: `closest('button, a')`.
- [ ] **Step 5: PASS.** `npx vitest run src/components/calendar/__tests__/CalendarWidget.taskClick.test.tsx src/features/tasks/board/__tests__/boardRoutes.test.ts src/features/tasks/board/__tests__/ProfileTasksWidget.test.tsx src/features/tasks/board/__tests__/OpenOnBoardButton.test.tsx src/features/tasks/board/__tests__/boardLogic.test.ts src/features/tasks/board/__tests__/TasksHome.test.tsx src/features/tasks/board/__tests__/TasksTablePage.test.tsx` — зелёные (AC-5).
- [ ] **Step 6: tsc и eslint по файлам.** `npx tsc --noEmit -p tsconfig.app.json 2>&1 | grep -E 'CalendarWidget|boardRoutes|ProfileTasksWidget'` — не больше, чем в базе; `npx eslint -c eslint.ci.config.js src/components/calendar/CalendarWidget.tsx src/features/tasks/board/boardRoutes.ts src/features/tasks/board/profile/ProfileTasksWidget.tsx src/components/calendar/__tests__/CalendarWidget.taskClick.test.tsx src/features/tasks/board/__tests__/boardRoutes.test.ts` — 0 ошибок.
- [ ] **Step 7: Commit** (контроллер, файлы задачи + `Plans.md`; R1.1 в `Plans.md` — `cc:WIP`, не `cc:完了`: проверка в браузере ещё впереди, отступление 2):
  ```
  feat(calendar): клик по задаче открывает её карточку на доске

  Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
  ```
- [ ] **Step 8 (контроллер, после коммита R1.1, до R1.8): проверка в браузере** (спека §2.1 п.2). Стенд `docker compose -f docker-compose.test-local.yml up -d --build` и `./scripts/bpp-e2e-seed.sh`, `/myprofile` под `admin` на `http://group.localhost:3000`, вид «Месяц», окно 1024×768. Задача с длинным заголовком — подменой ответа `GET /api/tasks/v1/calendar/timeline*` в Playwright `page.route` (`route.fetch()`, первой задаче — `summary` в 80 символов, `due_date` сегодня; в базу не пишется). Ожидание: правый край плашки (`getBoundingClientRect().right`) не правее правого края ячейки дня, у плашки `scrollWidth > clientWidth` (текст обрезан), клик по плашке открывает `/tasks/board?card=<id>` с окном карточки. Прошла — `cc:完了 [<коммит>]` в `Plans.md`; нет — возврат полосе A, исправление в файлах R1.1 отдельным коммитом, повтор.

---

### Task R1.2: Полная история встреч — вкладка `/conference?tab=history` (п.5) `[tdd:required]`

**Lane:** A. **Depends:** R1.0. Спека §2.2.

**Files:**
- Create: `frontend/src/components/conference/ConferenceHistoryList.tsx` — перенос блока «История» из `pages/conference/ConferenceHistory.tsx` (сводка `conference.history.summary`, «Все / Мои», поиск 400 мс, постраничка по `PAGE_LIMIT = 25` «Назад / Вперёд», «Ничего не найдено» / «Встреч пока не было», тост ошибки, `SessionRow` из `components/conference/OverviewPanels`).
- Modify: `frontend/src/pages/ConferencePage.tsx` — `<Tabs defaultValue="create">` (`:2395`) → управляемые по `?tab=`; вкладка «История» (`:2451-2479`); удалить запрос `['conference-recent']` (`:785-796`), кнопку «Вся история» (`:2474`) и комментарии `:786`, `:2447-2450`.
- Modify: `frontend/src/pages/conference/ConferenceHistory.tsx` — целиком становится переадресацией, **с сохранённым `export default`**: `export default function ConferenceHistory() { return <Navigate to="/conference?tab=history" replace />; }`. Модуль грузит `app/routing/lazyPages.ts:137` (`React.lazy(() => import('@/pages/conference/ConferenceHistory'))`); без `default` маршрут `/conference/history` упал бы при загрузке, а tsc по файлам задачи без `lazyPages` этого бы не увидел.
- Modify: `frontend/src/pages/conference/ConferenceSessionDetail.tsx:126`, `:141` — «К списку встреч» → `/conference?tab=history`.
- Modify: `frontend/src/components/profile/ProfileSidebar.tsx:306` — удалить пункт `id: 'conference-history'`.
- Tests (правка/создание): `frontend/src/components/conference/__tests__/ConferenceHistoryList.test.tsx` (новый), `frontend/src/pages/__tests__/ConferencePageTabs.test.tsx` (новый), `frontend/src/pages/conference/__tests__/ConferenceHistory.test.tsx` (переписать), `frontend/src/pages/__tests__/ConferencePageCompanyContext.test.tsx` (второй тест), `frontend/src/components/profile/__tests__/ProfileSidebar.test.tsx` (дописать).
- Run-only tests: `frontend/src/pages/conference/__tests__/ParticipantsSummary.test.tsx`, `frontend/src/pages/__tests__/participantsMap.test.ts`, `frontend/src/app/navigation/hrNavAccess.test.ts`, `frontend/src/app/routing/routeDefinitions.test.ts` (таблица маршрутов, импортирует `lazyPages`).
- Не трогать: `app/routing/lazyPages.ts`, `app/routing/routeDefinitions.ts` (маршруты `/conference/history` и `/conference/history/:sessionId` остаются), адреса уведомлений (`backend/apps/notifications/services/links.py`, `backend/apps/conference/tasks.py`, `frontend/src/api/tasks.ts:985`), `STRUCTURE.md` (это R1.8), словари (G-6: неиспользуемые ключи остаются).

**Interfaces:**
- Produces: `export function ConferenceHistoryList({ enabled }: { enabled: boolean }): JSX.Element`. Ключ запроса прежний `['conference-history', scope, query, page]`, при `enabled === false` запрос не уходит. Эффект задержки поиска: если `searchInput.trim() === query` — таймер не ставится, `setQuery`/`setPage(1)` не зовутся (спека §2.2 п.1). Состояние списка при уходе с вкладки не хранится.
- `ConferencePage`: `tab` из `useSearchParams` (`create|join|today|live|history`, иначе `create`); смена вкладки пишет параметр с `{ replace: true }`, прочие параметры сохраняются; «История» рендерит `<ConferenceHistoryList enabled={!!token && hasCompanyContext} />`. Radix размонтирует неактивный `TabsContent` — на «Создать» `listSessions` не зовётся.

- [ ] **Step 1: `ConferenceHistoryList.test.tsx`.** `listSessions` замокан: `{items: [две встречи], pages: 2, total: 30, recorded_total: 3}`; таймеры по G-17.
  - `it('показывает встречи и листает вперёд')` — обе встречи видны; клик «Вперёд» → `listSessions` вызван с `page: 2` (AC-1).
  - `it('не откатывает страницу задержкой поиска при монтировании')` — сразу после монтирования «Вперёд», затем 400 мс → последний вызов с `page: 2`, вызова с `page: 1` после `page: 2` нет; ввод одного пробела и 400 мс → новых вызовов нет, страница 2 (AC-1а).
  - `it('ищет на сервере с задержкой 400 мс')` — ввод «план»: до 400 мс вызова с `q` нет; после — `listSessions` с `q: 'план'`, `page: 1` (AC-2).
  - `it('при enabled=false ничего не грузит')` — `listSessions` не вызван (AC-3).
- [ ] **Step 2: `ConferenceHistory.test.tsx` (переписать).** Только переадресация (AC-4), и **по настоящей таблице маршрутов**, а не по собранным в тесте `<Route>`: ломается здесь в первую очередь порядок записей `app/routing/routeDefinitions.ts:72-79` (комментарий там предупреждает: статический `/conference/history` стоит перед параметрическим `:sessionId`) и `export default` модуля. Подготовка — по образцу `features/bpp/BppLayout.test.tsx:243-252`:
  - `const conferenceRoutes = protectedRoutes.filter((r) => r.path.startsWith('/conference'))` (`@/app/routing/routeDefinitions`) — порядок как в приложении;
  - рендер `renderWithProviders(<><Suspense fallback={null}><Routes>{conferenceRoutes.map(({ path, component: Page }) => <Route key={path} path={path} element={<Page />} />)}</Routes></Suspense><LocationProbe /></>, { route })`; `LocationProbe` — `function LocationProbe() { location = useLocation(); return null; }` с `let location: ReturnType<typeof useLocation>` в теле файла;
  - моки страниц, которые грузят ленивые записи (`vi.mock` действует и на динамический `import()`): `vi.mock('@/pages/ConferencePage', () => ({ default: () => <div>Раздел конференций</div> }))` и `vi.mock('@/pages/conference/ConferenceSessionDetail', () => ({ default: () => { const { sessionId } = useParams(); return <div>Карточка встречи {sessionId}</div>; } }))` (`useParams` — из `react-router-dom`). Сам `ConferenceHistory` не мокается. API карточки встречи (`@/api/conference`) при таком моке не зовётся, мокать его не нужно.
  - `it('/conference/history ведёт на вкладку истории')` — `route: '/conference/history'` → `await screen.findByText('Раздел конференций')`, `location.pathname === '/conference'`, `location.search === '?tab=history'`;
  - `it('/conference/history/7 по-прежнему открывает карточку встречи')` — `route: '/conference/history/7'` → `await screen.findByText('Карточка встречи 7')`, `location.pathname === '/conference/history/7'`.
  Прежние три проверки вкладок «Сегодня / Идут сейчас» (`:46`, `:52`, `:62`) переносятся в Step 3, а не удаляются.
- [ ] **Step 3: `ConferencePageTabs.test.tsx` (новый).** Моки — как в `ConferencePageCompanyContext.test.tsx` (`@/api/conference`, `@/api/client`, `profileStorage`, `companyFromHost` → `'htq'`, `Header` и `BackToProfile` → `() => null`); рендер `renderWithProviders(<><Routes><Route path="/conference" element={<ConferencePage />} /></Routes><LocationProbe /></>, { route: '/conference?tab=today' })` — `LocationProbe` тот же, что в Step 2 (стоит вне `<Routes>`, поэтому видит адрес после `setSearchParams` страницы; переходы внутри `MemoryRouter` делает сама страница кликом по вкладке, навигатор в тесте не нужен).
  - `it('вкладка «Сегодня» показывает сегодняшнюю встречу')` — «Планёрка» видна.
  - `it('«Идут сейчас» пустая и пишет ?tab=live')` — `await user.click(await screen.findByRole('tab', { name: /Идут сейчас/i }))` → «Сейчас никто не разговаривает», `await waitFor(() => expect(location.search).toBe('?tab=live'))`.
  - `it('пока сводка грузится, «Сегодня встреч нет» не показывается')` — пока `fetchOverview` не ответил.
  - `it('?tab=history на хосте компании грузит историю по 25')` — вкладка активна, `listSessions` с `limit: 25`; `it('на /conference история не грузится')` — `listSessions` не вызван; `it('на голом домене ?tab=history ничего не грузит')` — `companyFromHost` → `null`, `listSessions` не вызван (AC-5).
- [ ] **Step 4: `ConferencePageCompanyContext.test.tsx`.** Второй тест (`:79-89`, `/room/r-1` хоста компании) переименовать в `'в комнате на хосте компании зовёт сводку, но не историю'`: `fetchOverview` вызван, кнопка «Пригласить по ссылке» есть, `listSessions` **не вызван**. Шапка файла (`:1-9`) перечисляет ручки, которые комната на **голом** домене не зовёт (`conference/v1/overview`, `sessions`), — это верный факт, его не вычёркивать. Шапку **дописать** одной фразой: на хосте компании комната зовёт сводку и ручки приглашений, а историю встреч (`sessions`) не зовёт и там — вкладок в комнате нет (`isRoomSelected`), список истории живёт во вкладке раздела (`components/conference/ConferenceHistoryList`). Первый тест (`:69`) — без правок.
- [ ] **Step 5: `ProfileSidebar.test.tsx`.** `it('нет пункта «История конференций»')` — ссылки с `href="/conference/history"` нет (AC-7).
- [ ] **Step 6: FAIL.** `cd frontend && npx vitest run src/components/conference/__tests__/ConferenceHistoryList.test.tsx src/pages/__tests__/ConferencePageTabs.test.tsx src/pages/conference/__tests__/ConferenceHistory.test.tsx src/pages/__tests__/ConferencePageCompanyContext.test.tsx src/components/profile/__tests__/ProfileSidebar.test.tsx`.
- [ ] **Step 7: Реализация** по Interfaces и Files.
- [ ] **Step 8: PASS.** Команда Step 6 плюс run-only `src/pages/conference/__tests__/ParticipantsSummary.test.tsx src/pages/__tests__/participantsMap.test.ts src/app/navigation/hrNavAccess.test.ts src/app/routing/routeDefinitions.test.ts` — всё зелёное (AC-6). Ссылки карточки встречи (тестами не покрыты: Step 2 её мокает): `grep -n 'to="/conference/history"' src/pages/conference/ConferenceSessionDetail.tsx` — пусто (сейчас `:126`, `:141`), `grep -c 'to="/conference?tab=history"' src/pages/conference/ConferenceSessionDetail.tsx` — 2.
- [ ] **Step 9: tsc и eslint по файлам.** `npx tsc --noEmit -p tsconfig.app.json 2>&1 | grep -E 'ConferencePage|ConferenceHistory|ConferenceSessionDetail|ProfileSidebar|routing/lazyPages|routing/routeDefinitions'` — не больше базы (`lazyPages` и `routeDefinitions` — чтобы увидеть потерю `export default`); `npx eslint -c eslint.ci.config.js` по пяти исходникам и пяти тест-файлам задачи — 0 ошибок.
- [ ] **Step 10: Commit:**
  ```
  feat(conference): полная история встреч — вкладка раздела, /conference/history переадресует

  Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
  ```

---

### Task R1.3: «Файлы отдела» на подложке `bg-page` (п.6)

**Lane:** A. **Depends:** R1.0. Спека §2.3.

**Files:**
- Modify: `frontend/src/pages/DepartmentFiles.tsx:311`, `:324`, `:344` — в трёх корнях `bg-gradient-to-br from-background via-background to-primary/5` → `bg-page`, прочие классы корня сохраняются. Карточки (`:568`, `:598`) и иконка у заголовка (`:360`) не меняются; `page-title` уже стоит (`:363`).
- Test: `frontend/src/pages/__tests__/DepartmentFiles.test.tsx` (дописать).

- [ ] **Step 1: Тест.** `it.each(['загрузка', 'нет папок', 'есть папки'])('корень страницы в состоянии «%s» — на bg-page')` — корневой элемент имеет класс `bg-page` и не имеет `bg-gradient-to-br` (AC-1).
- [ ] **Step 2: FAIL.** `cd frontend && npx vitest run src/pages/__tests__/DepartmentFiles.test.tsx`.
- [ ] **Step 3: Правка** трёх корней.
- [ ] **Step 4: PASS.** Та же команда — новые и четыре прежних теста зелёные (AC-2).
- [ ] **Step 5: tsc и eslint по файлам** (`grep -E 'DepartmentFiles'`; `npx eslint -c eslint.ci.config.js src/pages/DepartmentFiles.tsx src/pages/__tests__/DepartmentFiles.test.tsx`) — не больше базы, 0 ошибок.
- [ ] **Step 6: Commit:**
  ```
  fix(files): «Файлы отдела» на подложке спокойного вида

  Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
  ```

---

### Task R1.4: Полоса прокрутки сверху у доски, таблицы задач и Гантов (п.8) `[tdd:required]`

**Lane:** B (голова цепочки B). **Depends:** R1.0. Спека §2.4.

**Files:**
- Create: `frontend/src/components/ui/dual-scroll.tsx`.
- Modify: `frontend/src/components/ui/table.tsx` — проп `containerRef` на внутренний `div.relative.w-full.overflow-auto` (`:98-100`).
- Modify: `frontend/src/features/tasks/board/BoardCanvas.tsx:107-112` — обёртка и полоса.
- Modify: `frontend/src/pages/hr/HRTasks.tsx:326-327` — **только** обёртка таблицы (колонки — R1.5b).
- Modify: `frontend/src/components/tasks/GanttChart.tsx` (`:97`, `:158`, `:185`), `frontend/src/components/tasks/ResourceGantt.tsx` (`:42`, `:64`, `:92`).
- Create tests: `frontend/src/components/ui/__tests__/dual-scroll.test.tsx` (и AC-8 про `Table`), `frontend/src/components/tasks/__tests__/GanttScroll.test.tsx`, `frontend/src/features/tasks/board/__tests__/BoardCanvas.test.tsx`.
- Run-only tests: `frontend/src/features/tasks/board/__tests__/BoardsPage.test.tsx`, `frontend/src/features/tasks/board/__tests__/BoardColumn.test.tsx`, `frontend/src/features/tasks/board/__tests__/BoardCard.test.tsx`, `frontend/src/pages/hr/__tests__/HRTasks.test.tsx`.
- Не трогать: `BoardsPage.tsx`.

**Interfaces:**
- Produces: `export function TopScrollbar({ target }: { target: HTMLElement | null }): JSX.Element | null` в `dual-scroll.tsx`. Цель — **элемент**, вызывающий держит его в состоянии через callback-ref (`const [el, setEl] = useState<HTMLDivElement | null>(null)`; `<div ref={setEl}>`). Полоса — соседний элемент над целью, не обёртка; рендерится в той же ветке условного рендера, что и цель. Разметка: внешний `div` `bar` — `overflow-x-auto overflow-y-hidden`, **без фиксированной высоты**, `aria-hidden="true"`; внутри распорка `h-px` шириной `target.scrollWidth - target.clientWidth + bar.clientWidth`. Рисуется, только если `target.scrollWidth > target.clientWidth`; `target === null` → `null`.
  - Пересчёт: `ResizeObserver` на `target`, **каждом** прямом потомке и на `bar` (пока отрисован; замер `bar` — и в `useLayoutEffect` после появления); `MutationObserver(target, { childList: true })` → `observe` новых, `unobserve` ушедших, пересчёт; смена `target` — старые наблюдатели `disconnect()`, новые на новый элемент; размонтирование — `disconnect()` обоих.
  - Синхронизация `scrollLeft` в обе стороны — сравнением: писать в другую сторону, только если `Math.abs(other.scrollLeft - source.scrollLeft) >= 1`. Флага «программная прокрутка» нет. Вертикаль не трогается.
- Produces: `Table` — `containerRef?: React.Ref<HTMLDivElement>` (объект и callback); разметка и классы по умолчанию прежние.

- [ ] **Step 1: `dual-scroll.test.tsx`.** jsdom без раскладки: `scrollWidth`/`clientWidth` цели и `bar` — `Object.defineProperty`; `scrollLeft` цели и `bar` — геттер/сеттер, сеттер считает записи и зажимает в `[0, scrollWidth - clientWidth]`; `scroll` тест шлёт сам (`fireEvent.scroll`) только после записи, изменившей значение; `ResizeObserver` — мок с учётом `observe`/`unobserve`/`disconnect` и ручным вызовом колбэка; `MutationObserver` — настоящий, ожидание `await waitFor`.
  - `it('ничего не рисует без переполнения и без цели')` — `500/500` и `target={null}` (AC-1).
  - `it('распорка равняет пределы двух полос')` — `1500/500`, `bar.clientWidth=500` (задаётся после первого рендера + колбэк `ResizeObserver` с записью для `bar`) → распорка 1500 px, `aria-hidden="true"`; цель `clientWidth=485` → распорка 1515, `распорка - bar.clientWidth === 1015` (AC-2).
  - `it('прокрутка синхронизируется в обе стороны')` — полоса 300 → цель 300; цель 200 → полоса 200 (AC-3).
  - `it('нет петли и нет залипания на упоре')` — одна прокрутка цели = одна запись в полосу; «эхо» не пишет; упор 1500 → обе зажаты до 1000, «эхо» молчит, затем цель 0 → полоса 0; запись того же значения не мешает следующей прокрутке (AC-4).
  - `it('исчезает при пропаже переполнения и отключает наблюдателей')` (AC-5).
  - `it('наблюдает всех детей и их состав')` — три потомка → `observe` для цели, трёх и `bar`; смена `bar.clientWidth` — пересчёт; четвёртый потомок — `observe` и пересчёт; удалён второй — `unobserve`; смена `scrollWidth` у не первого потомка — пересчёт (AC-6).
  - `it('переезжает на новую цель')` — старые отключены, новые наблюдаются, синхронизируется только новая (AC-7).
  - `describe('Table containerRef')` — `it('без containerRef разметка прежняя')` (класс `relative w-full overflow-auto`); `it('containerRef получает обёртку')` — объект и callback (AC-8).
- [ ] **Step 2: `BoardCanvas.test.tsx` (новый).** `vi.mock('@/components/ui/dual-scroll')` — заглушка всегда рендерит `<div data-testid="top-scrollbar" />` и запоминает `target`; `@hello-pangea/dnd` не мокается (как в `BoardColumn.test.tsx`); `BoardCanvas` с двумя-тремя колонками на минимальных пропсах. `it('верхняя полоса — сосед холста, а не предок колонок')` — `target` = элемент с колонками; заглушка — `target.previousElementSibling`; у обёртки классы `flex h-full min-h-0 flex-col`, у холста — `min-h-0 flex-1 overflow-auto` (AC-9).
- [ ] **Step 3: `GanttScroll.test.tsx` (новый).** Та же заглушка `dual-scroll`.
  - `it('GanttChart: полоса над контейнером прокрутки')` — одна задача с датами: `target` — `div.overflow-x-auto.rounded-lg.border`, заглушка — его `previousElementSibling`; то же `it('ResourceGantt: полоса над контейнером прокрутки')` с одним ресурсом.
  - `it('порядок хуков: пусто → данные → пусто')` — `GanttChart` `tasks=[]→[задача]→[]`, `ResourceGantt` `resources=[]→[ресурс]→[]`; шпион `console.error` не вызван, на пустом шаге — текст пустого состояния, заглушки нет (AC-10).
- [ ] **Step 4: FAIL.** `cd frontend && npx vitest run src/components/ui/__tests__/dual-scroll.test.tsx src/components/tasks/__tests__/GanttScroll.test.tsx src/features/tasks/board/__tests__/BoardCanvas.test.tsx`.
- [ ] **Step 5: Реализация.**
  - `dual-scroll.tsx`, `containerRef` в `table.tsx`.
  - `BoardCanvas`: между `DragDropContext` и холстом — `div.flex.h-full.min-h-0.flex-col`; в ней `<TopScrollbar target={canvas} />`, затем холст с прежними классами `:111`, но `min-h-0 flex-1` вместо `h-full`, `ref={setCanvas}`. Комментарий `:107-110` дополнить: полоса — сосед холста, не предок колонок, вложенной прокрутки нет.
  - `HRTasks`: убрать внешний `div.overflow-x-auto` (`:326`), `<Table containerRef={setEl}>`, `<TopScrollbar target={el} />` над таблицей в той же ветке условного рендера.
  - Ганты: `useState` callback-ref **рядом с `useMemo`, до раннего `return`** (`GanttChart.tsx:97/158`, `ResourceGantt.tsx:42/64`); `ref={setEl}` на `div.overflow-x-auto` (`GanttChart.tsx:185`, `ResourceGantt.tsx:92`), `<TopScrollbar target={el} />` над ним.
- [ ] **Step 6: PASS.** Команда Step 4 плюс run-only `src/features/tasks/board/__tests__/BoardsPage.test.tsx src/features/tasks/board/__tests__/BoardColumn.test.tsx src/features/tasks/board/__tests__/BoardCard.test.tsx src/pages/hr/__tests__/HRTasks.test.tsx` — зелёные без правок (AC-9).
- [ ] **Step 7: tsc и eslint по файлам.** `grep -E 'dual-scroll|ui/table|BoardCanvas|HRTasks|GanttChart|ResourceGantt'` — не больше базы; eslint по шести исходникам и трём новым тестам — 0 ошибок, без новых `react-hooks/*`.
- [ ] **Step 8: Commit** (контроллер, файлы задачи + `Plans.md`; R1.4 — `cc:WIP`, отступление 2):
  ```
  feat(tasks): полоса прокрутки сверху у доски, таблицы задач и Гантов

  Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
  ```
- [ ] **Step 9 (контроллер, после коммита R1.4, до старта R1.5b): AC-11 в браузере.** Стенд и сид — как в R1.1 Step 8, Chrome на Windows. Доска с переполнением по ширине (личная доска `admin` на пилоте; колонок мало — окно 900 px или показать скрытые колонки в «Колонках»): у верхней полосы нет своей вертикальной полосы прокрутки, перетаскивание верхней полосы до конца доводит холст до последней колонки, прокрутка холста до конца доводит верхнюю полосу до конца. `/tasks/list` под `admin` (администратор задач) при окне 700 px — то же для таблицы. Желательно — перетаскивание карточки между колонками (вне DoD, спека §2.4 «Вне объёма»). Прошла — `cc:完了 [<коммит>]` у R1.4, после этого стартует R1.5b; нет — возврат полосе B, исправление в файлах R1.4 отдельным коммитом, повтор.

---

### Task R1.5b: Карточка человека при наведении — интерфейс (п.10, часть 2) `[tdd:required]`

**Lane:** B. **Depends:** R1.4 в `cc:完了` (общий `HRTasks.tsx`; AC-11 проверен в браузере), коммит R1.5a (код контракта: `PersonCard`, `peopleApi.card`, `cardKeys.personCard`, портал `hover-card`, `avatarSources`, `CreateRoomPayload`). Спека §2.5 п.7–8, 10–12а; AC-8, AC-8а, AC-9…AC-13, AC-14 (часть `PersonHoverCard.test.tsx`), AC-14а, AC-15, AC-15а, AC-17, AC-18. AC-16 и часть AC-14 (`media.test.ts`) — в R1.5a.

**Files:**
- Create: `frontend/src/components/people/PersonHoverCard.tsx`.
- Modify: `frontend/src/pages/hr/HRTasks.tsx` — колонки (`:330-338`, `:396-414`).
- Modify: `frontend/src/features/tasks/board/BoardCard.tsx:105-109`, `frontend/src/features/tasks/board/card/CardModal.tsx:265-269`, `frontend/src/features/tasks/board/card/ActivityFeed.tsx:171`.
- Modify: `frontend/public/locales/ru/translation.json`, `frontend/public/locales/en/translation.json` — подписи колонки «Автор» и объединённой «Ключ», тексты карточки («Написать», «Не удалось открыть чат») и прочие новые ключи.
- Create tests: `frontend/src/components/people/__tests__/PersonHoverCard.test.tsx`, `frontend/src/features/tasks/board/card/__tests__/ActivityFeed.test.tsx`.
- Modify tests: `frontend/src/features/tasks/board/__tests__/BoardCard.test.tsx`, `frontend/src/features/tasks/board/card/__tests__/CardModal.test.tsx`, `frontend/src/pages/hr/__tests__/HRTasks.test.tsx`.
- Run-only tests: `frontend/src/components/__tests__/RadixLayerStack.test.tsx`, `frontend/src/features/tasks/board/__tests__/BoardColumn.test.tsx`, `frontend/src/features/tasks/board/__tests__/BoardsPage.test.tsx`, `frontend/src/features/tasks/board/card/__tests__/CardFields.test.tsx`, `frontend/src/lib/i18n/__tests__/translationKeys.test.ts`, `frontend/src/components/hr/__tests__/CardT2SectionDialog.test.tsx`, `frontend/src/components/hr/__tests__/EmployeeFormDialog.test.tsx`. Задвоившиеся из-за `sr-only`-имени совпадения `getByText` в них уточнять через `within`, не удалять (AC-18); если правка понадобилась — файл переходит в «Modify tests» и называется в отчёте контроллеру (он добавит его в коммит).
- Не трогать: `MembersPopover.tsx`, `FilterDrawer.tsx` (карточку не получают), файлы R1.5a (`hover-card.tsx`, `UserAvatar.tsx`, `lib/media.ts`, `card/types.ts`, `card/api.ts`, `messenger/*` — полоса A), `types/tasks.ts` (`reporter: number` не меняется), `hydration.user_avatar`.

**Interfaces:**
- Consumes (из R1.5a): `PersonCard`, `peopleApi.card`, `cardKeys.personCard`, `HoverCard*` с порталом, `UserAvatar` с `avatarSources`, `messengerApi.createRoom(CreateRoomPayload)`.
- `<PersonHoverCard userId: number; name?: string; disabled?: boolean>{children}</PersonHoverCard>`:
  - **внешний компонент** — только `useState(open)` и сброс `open` в `false`, когда `disabled` стал `true`; `HoverCard open={open && !disabled} onOpenChange={setOpen} openDelay={300}`; `HoverCardTrigger asChild` на `span` вокруг `children` (не `a`);
  - `HoverCardContent onClick={stop} onPointerDown={stop} onMouseDown={stop} onKeyDown={stop}` (`stop = e => e.stopPropagation()`, без `preventDefault`), обработчики — пропсами самого `HoverCardContent`, не обёртки; `forceMount` не передаётся;
  - **внутренний `PersonCardBody`** (тот же файл, ребёнок `HoverCardContent`, монтируется только открытым) — `useQuery({ queryKey: cardKeys.personCard(userId), queryFn: () => peopleApi.card(userId), staleTime: 5 * 60_000 })`, `useActiveProfile`, `usePermissions`, `useNavigate`, мутация «Написать»: `messengerApi.createRoom({ room_type: 'direct', participant_ids: [userId] })` (`features/messenger/api/messengerApi.ts`) → `navigate(messengerRoomPath(room.id))` (`features/messenger/roomDeepLink.ts`), ошибка — `reportApiError` (`lib/apiError.ts`) с текстом `t(…, 'Не удалось открыть чат')`. Содержимое: `<UserAvatar url={avatar_url} name={…} size={48} />`, ФИО (пока нет данных — `name` из пропса), должность и отдел (пустые не рисуются), почта `mailto:`, «Написать» (скрыта для `userId === Number(activeProfile?.id)`, без `atLeast('messenger', 'write')` и если человека нет в ответе). Телефона нет.
- `HRTasks`: «Тип» сливается с «Ключом» (иконка типа перед ключом, название типа — `title` и `sr-only`); «Исполнители» — до трёх `UserAvatar size={24}` (`url={a.avatar_url}`) с ★ у главного и «+N», каждый в `PersonHoverCard` с `name`, внутри триггера `<span className="sm:sr-only">{имя}</span>`; пустой `assignees` и есть `task.assignee` — один аватар `assignee`/`assignee_name`; нет обоих — «—»; новая колонка «Автор» — `task.reporter`/`task.reporter_name`, `reporter == null` — «—» без аватара и карточки; имя `#<id>`, если имени нет. Колонок не больше 9. Подписи `TableHead` — в ru и en.
- `BoardCard` (с `disabled={dragging}`), `CardModal` — `UserAvatar` в `PersonHoverCard`, `title` с `span` убран, внутри триггера `<span className="sr-only">{имя}</span>`, `ring-*` на прежнем `span`. `ActivityFeed` — только при `entry.actor`, без `sr-only` (имя уже рядом текстом).

- [ ] **Step 1: `PersonHoverCard.test.tsx` (новый).** `peopleApi` (`@/features/tasks/board/card/api`), `messengerApi`, `useActiveProfile`, `usePermissions`, `@/components/ui/UserAvatar` замоканы; таймеры — G-17; открытые проверки — `renderWithProviders`, закрытые — голый `render()` из `@testing-library/react`.
  - `it('через 300 мс после наведения один запрос и данные человека')` — до 300 мс `peopleApi.card` не вызван; затем один вызов с 7 (через `peopleApi.card`, ключ `cardKeys.personCard(7)`, AC-17); «Инженер», «ИТ», `getByRole('link', {name: 'i@x.kz'})` с `href="mailto:i@x.kz"` (AC-8).
  - `it('закрытый триггер рендерится без провайдеров и ничего не зовёт')` — голый `render()`: «ИИ» в документе, `useActiveProfile`, `usePermissions`, `peopleApi.card` не вызваны; двадцать триггеров — ни одного вызова (AC-8а).
  - `it('без должности и отдела нет текста null')`; `it('ушедший человек — ФИО из name, без «Написать»')` (AC-9).
  - `it('«Написать» открывает direct-комнату')` — `createRoom({room_type: 'direct', participant_ids: [7]})`, переход на `/messenger?room=<id>`; `it('нет «Написать» себе и без messenger:write')` (AC-10).
  - `it('нажатия и клики внутри карточки не доходят до родителя')` — родитель с `onClick`, `onPointerDown`, `onMouseDown`, `onKeyDown`; клик и нажатие по «Написать» и почте, `fireEvent.keyDown(«Написать», {key: 'Enter'})` — ни один не вызван; первый потомок элемента `[data-radix-popper-content-wrapper]` — узел, где `pointerDown` по пустому месту тоже не доходит (AC-11).
  - `it('карточка в портале, не внутри строки')` — внутри `<tr>` в `overflow: auto`: `row.contains(getByText('Инженер')) === false`, содержимое — потомок `document.body` (AC-12).
  - `it('клик по почте не закрывает окно Dialog')` — карточка на аватаре внутри открытого `Dialog` из `components/ui/dialog`, диалог в DOM (AC-13).
  - `it('аватар карточки — url из ответа и size 48')` — мок `UserAvatar` вызван с `url: '/api/media/v1/files/<uuid>'`, `size: 48` (AC-14).
  - `it('disabled: не открывается и закрывает открытую')` — наведение + 300 мс → содержимого и запроса нет; открыта → перерендер с `disabled` → содержимое пропало (AC-14а).
- [ ] **Step 2: `ActivityFeed.test.tsx` (новый).** `PersonHoverCard` замокан заглушкой с `data-testid="person-card"`: `it('аватар автора события — в карточке человека')`; `it('у записи автоматизации карточки нет')` (`actor: null`) (AC-15а).
- [ ] **Step 3: `BoardCard.test.tsx` (дописать, на голом `render()`).** `it('у аватара участника нет title, имя — sr-only')` — `getByText('Иванов')` с классом `sr-only`, у обёртки аватара атрибута `title` нет (AC-15а); `it('при перетаскивании карточка человека не открывается')` — `dragging`, наведение + 300 мс → нет (AC-14а). `renderCard` не оборачивать провайдерами и не мокать `useActiveProfile`/`usePermissions` (AC-18): если понадобилось — хуки попали во внешний компонент, это нарушение п.7.
- [ ] **Step 4: `CardModal.test.tsx` (дописать).** `it('у исполнителя нет title, имя — sr-only')` (AC-15а).
- [ ] **Step 5: `HRTasks.test.tsx` (дописать).**
  - `it('не больше 9 колонок и список на телефоне')` — `th` ≤ 9, `data-stack="on"`;
  - `it('колонка «Автор»: имя текстом, sm:sr-only')` — `reporter: 3, reporter_name: 'Петров'` → `within(ячейка).getByText('Петров')` с классом `sm:sr-only`; `reporter: null` → «—», карточки нет;
  - `it('четыре исполнителя — три имени и +1')`;
  - `it('запасной исполнитель и прочерк')` — пустые `assignees`, `assignee: 5, assignee_name: 'Иванов'` → «Иванов» в ячейке исполнителей; без обоих — «—»;
  - `it('data-label ячеек — названия колонок, текст — имена')` (AC-15).
- [ ] **Step 6: FAIL.** `cd frontend && npx vitest run src/components/people/__tests__/PersonHoverCard.test.tsx src/features/tasks/board/card/__tests__/ActivityFeed.test.tsx src/features/tasks/board/__tests__/BoardCard.test.tsx src/features/tasks/board/card/__tests__/CardModal.test.tsx src/pages/hr/__tests__/HRTasks.test.tsx`.
- [ ] **Step 7: Реализация** по Interfaces; ключи — в `ru` и `en`.
- [ ] **Step 8: PASS.** Команда Step 6 плюс run-only: `src/components/__tests__/RadixLayerStack.test.tsx src/features/tasks/board/__tests__/BoardColumn.test.tsx src/features/tasks/board/__tests__/BoardsPage.test.tsx src/features/tasks/board/card/__tests__/CardFields.test.tsx src/lib/i18n/__tests__/translationKeys.test.ts src/components/hr/__tests__/CardT2SectionDialog.test.tsx src/components/hr/__tests__/EmployeeFormDialog.test.tsx` — зелёные (AC-18).
- [ ] **Step 9: tsc и eslint по файлам.** tsc — `grep -E 'PersonHoverCard|HRTasks|BoardCard|CardModal|ActivityFeed'`: не больше, чем в выводе, который контроллер снял после **более позднего** из коммитов R1.4 и R1.5a (G-10; `HRTasks` правит R1.4, импорты карточки — R1.5a); eslint по всем исходникам и тест-файлам задачи — 0 ошибок, без новых `react-hooks/*`.
- [ ] **Step 10: Commit** (контроллер, файлы задачи + `Plans.md`; `cc:完了` — перед коммитом: проверки в браузере в DoD R1.5b нет):
  ```
  feat(tasks): карточка человека при наведении на аватар

  Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
  ```
- [ ] **Step 11 (контроллер, после коммита R1.5b, до R1.8; вне DoD):** живые данные в карточке на стенде — должность, отдел, аватар 96 px, «Написать» → чат. Найденное — исправлением в файлах R1.5a (данные) или R1.5b (интерфейс) отдельным коммитом.

---

### Task R1.6: «+ Общая задача» на доске — то же окно, что Ctrl+K (п.11) `[tdd:required]`

**Lane:** B. **Depends:** R1.5b (общие словари). Спека §2.6.

**Files:**
- Create: `frontend/src/lib/tasks/createTaskDialog.ts`.
- Modify: `frontend/src/components/Header.tsx` — `isCreateOpen` (`:46`), Ctrl+K (`:87-109`), окно (`:395-402`).
- Modify: `frontend/src/components/tasks/CreateTaskModal.tsx` — эффект открытия (`:108-126`), `createMutation.onSuccess` (`:246-267`), `handleCreate` (`:344-350`).
- Modify: `frontend/src/features/tasks/board/BoardHeader.tsx` (`BoardHeaderProps` `:21-36`, кнопка перед «Запросами» `:64`), `frontend/src/features/tasks/board/BoardsPage.tsx:192-206`.
- Modify: `frontend/public/locales/ru/translation.json`, `frontend/public/locales/en/translation.json` — `tasks.board.createTask`.
- Create tests: `frontend/src/lib/tasks/createTaskDialog.test.tsx` (рядом с модулем, как прочие тесты `lib/tasks/`), `frontend/src/features/tasks/board/__tests__/BoardHeader.test.tsx`, `frontend/src/components/tasks/__tests__/CreateTaskModal.defaults.test.tsx`.
- Modify tests: `frontend/src/components/__tests__/Header.test.tsx`, `frontend/src/features/tasks/board/__tests__/BoardsPage.test.tsx`.
- Run-only: `frontend/src/components/tasks/__tests__/CreateTaskModal.recruitment.test.tsx`, `frontend/src/lib/i18n/__tests__/translationKeys.test.ts`, `frontend/src/components/hr/__tests__/CardT2SectionDialog.test.tsx`, `frontend/src/components/hr/__tests__/EmployeeFormDialog.test.tsx`.
- Не трогать: окна `HRTasks.tsx:460`, `HRTaskDetail.tsx:779`, `RecruitmentPage.tsx:300` (свои экземпляры; на них действуют только п.6/6а через `CreateTaskModal`).

**Interfaces:**
- `createTaskDialog.ts`: `type CreateTaskDefaults = { department?: number; project?: number }`; `let snapshot = { open: false, defaults: {} }`; `openCreateTask(defaults?: CreateTaskDefaults): void` и `closeCreateTask(): void` — единственные, кто заменяет `snapshot` новым объектом и будит подписчиков; `closeCreateTask()` при закрытом окне снимок не меняет и не будит; `getCreateTaskSnapshot()` — тот же объект; `useCreateTaskDialog()` = `useSyncExternalStore(subscribe, getCreateTaskSnapshot)`. Закрытие сбрасывает `defaults` в `{}`. Без новых зависимостей.
- `Header`: окно читает хранилище, `defaultDepartment`/`defaultProject` из `defaults`, `onOpenChange(false)` → `closeCreateTask()`; `useEffect(() => () => closeCreateTask(), [])` и эффект по `[location.pathname]` → `closeCreateTask()` (вызов при монтировании безвреден, флага первого рендера нет). Ctrl+K/⌘K: фокус в `input|textarea|select|[contenteditable]` → ничего; иначе `if (!getCreateTaskSnapshot().open) { e.preventDefault(); openCreateTask(); }`; открытое окно Ctrl+K не закрывает. Зависимости эффекта клавиш `[isLoggedIn]` не меняются.
- `BoardHeader`: проп `onCreateTask: () => void`; `Button variant="ghost" size="sm"` с `hover:`-классами соседей, иконка `Plus`, `t('tasks.board.createTask', 'Общая задача')`, перед «Запросами». `BoardsPage`: отдел и `board?.can.create === true` → `openCreateTask({ department: id })`; отдел без `can.create` или доска не загружена → `openCreateTask()`; проект → `openCreateTask({ project: id })`; личная → `openCreateTask()`.
- `CreateTaskModal`: `applied = useRef<{department?: number; project?: number}>({})`; `latest = useRef({form, departmentIds, assigneeDraft}); latest.current = {…}` в теле; эффект открытия (зависимости прежние) по `latest.current`/`applied.current` решает подстановку и сброс (спека §2.6 п.6: совпавшая с `applied` или уже выбранная подстановка ничего не меняет; иначе заменяет; без подстановки нетронутая прошлая очищается; изменение проекта этим открытием сбрасывает `site`/`roadmap`/`site_block`; изменение «Отделов» — `supervisor` и `assigneeDraft`, кроме `defaultAssignee`) и зовёт сеттеры готовыми значениями, без вложенных `setState`; `onSuccess` — `applied.current = {}` и `invalidateQueries({ queryKey: ['tasks', 'board'] })` вдобавок к прежним; `handleCreate` кладёт `roadmap`, только если `form.projectMode === 'attached' && form.project` (п.6а). `useReducer` не вводится.

- [ ] **Step 1: `createTaskDialog.test.tsx`** (`afterEach(() => closeCreateTask())`):
  - `it('openCreateTask и closeCreateTask меняют снимок')` — `{open: true, defaults: {department: 5}}` → `{open: false, defaults: {}}` (AC-1).
  - `it('снимок стабилен и не будит лишний раз')` — два `getCreateTaskSnapshot()` `toBe`; счётчик рендеров на `useCreateTaskDialog()` — после монтирования и одного `openCreateTask()` ровно 2, шпион `console.error` не вызван; `closeCreateTask()` при закрытом окне — нового рендера нет (AC-1а).
- [ ] **Step 2: `Header.test.tsx` (дописать).** Мок `../tasks/CreateTaskModal` (`:28`) → рендерящий: `({ open, defaultDepartment, defaultProject }) => open ? <div role="dialog" data-testid="create-task" data-department={defaultDepartment ?? ''} data-project={defaultProject ?? ''} /> : null`; новые проверки начинаются с `vi.useRealTimers()`, ожидание — `findByTestId`; `afterEach(() => closeCreateTask())`. Старые тесты файла с этим моком — зелёные.
  - `it('Ctrl+K в поле ввода окно не открывает')`; `it('Ctrl+K вне поля открывает одно окно, повтор его не закрывает и не дублирует')` (`getAllByRole('dialog')` длины 1); `it('openCreateTask({department: 5}) передаёт отдел окну')` — `data-department="5"` (AC-2).
  - AC-3 — как читать адрес и переходить внутри `MemoryRouter`. Файл сейчас рендерит голый `render(<MemoryRouter initialEntries={['/myprofile']}><Header /></MemoryRouter>)` (`mount()`, `:38-44`), навигатора и пробы адреса в нём нет. Для AC-3 — свой `mountWithNavigator(route = '/tasks/board')`: `render(<MemoryRouter initialEntries={[route]}><Header /><Navigator /></MemoryRouter>)`, где `function Navigator() { navigateRef.current = useNavigate(); return null; }` и `const navigateRef: { current: NavigateFunction | null } = { current: null }` в теле файла (`useNavigate`, `NavigateFunction` — из `react-router-dom`). Переход — `act(() => navigateRef.current!('/tasks/board?card=5'))`. Состояние окна — `getCreateTaskSnapshot().open` и `queryByTestId('create-task')`. `profileState.isLoggedIn = true` (окно рендерится только вошедшему, `Header.tsx:395`).
  - `it('уход на другой pathname закрывает окно, смена ?card= — нет')` — `mountWithNavigator('/tasks/board')`, `act(() => openCreateTask())`, `await findByTestId('create-task')`; переход на `/tasks/board?card=5` → окно на месте, `getCreateTaskSnapshot().open === true`; переход на `/myprofile` → `queryByTestId('create-task')` нет, `getCreateTaskSnapshot().open === false`. `it('размонтирование шапки закрывает окно')` — открыть, `view.unmount()` → `getCreateTaskSnapshot().open === false` (AC-3).
  - `it('«/» в поле ввода не запускает поиск')` (AC-10).
- [ ] **Step 3: `BoardHeader.test.tsx` (новый).** `BoardHeader` нельзя рендерить голым `render()`: внутри `BoardSwitcher` (`useBoardsList`, `useNavigate`), `Link` на автоматизацию и `BoardButtonsBar` у досок, кроме личной (`BoardHeader.tsx:47-62`). Подготовка: `vi.mock('../BoardSwitcher', () => ({ BoardSwitcher: () => null }))`; рендер `renderWithProviders(<BoardHeader boardKey={{ kind: 'personal' }} title="" activeFilters={0} hiddenColumns={0} canAdmin={false} showViews={false} onOpenFilter={vi.fn()} onResetFilter={vi.fn()} onOpenSettings={vi.fn()} onToggleNotifications={vi.fn()} requestsCount={0} onOpenRequests={vi.fn()} onCreateTask={onCreateTask} />)` — у личной доски нет `BoardButtonsBar` и ссылки на автоматизацию, при `showViews={false}` нет `TasksViewToggle`, поэтому `@/api/client` мокать не нужно. `it('«Общая задача» вызывает onCreateTask и стоит до «Запросов»')` — `await user.click(getByRole('button', { name: /Общая задача/ }))` → `onCreateTask` вызван один раз; кнопка «Общая задача» в DOM раньше «Запросов»: `create.compareDocumentPosition(requests) & Node.DOCUMENT_POSITION_FOLLOWING` (AC-4).
- [ ] **Step 4: `BoardsPage.test.tsx` (дописать).** `openCreateTask` — голый `vi.fn()`, настоящая функция не зовётся: `vi.mock('@/lib/tasks/createTaskDialog', async (importOriginal) => ({ ...(await importOriginal<typeof import('@/lib/tasks/createTaskDialog')>()), openCreateTask: vi.fn() }))`; `beforeEach` файла уже зовёт `vi.clearAllMocks()` (`BoardsPage.test.tsx:88-92`). Хранилище окна этим файлом не трогается, поэтому `afterEach(closeCreateTask)` (G-14) здесь не нужен. Шапка (`@/components/Header`) уже замокана (`:18`). Адреса и ответы: `renderAt('/tasks/board/department/5')` с ответом доски `boardResponse({ create: true }, 'department')` и `board.id = 5` (спредом поверх `boardResponse`: его `id` для общих досок — 7); то же с `boardResponse({ create: false }, 'department')`; `renderAt('/tasks/board/project/9')` с `boardResponse({}, 'project')` и `board.id = 9`; личная — `renderAt('/tasks/board')`. Клик — `await user.click(await screen.findByRole('button', { name: /Общая задача/ }))`.
  - `it('доска отдела с can.create подставляет отдел')` → `expect(openCreateTask).toHaveBeenCalledWith({ department: 5 })`;
  - `it('без can.create — без отдела')` → `toHaveBeenCalledWith()` (ноль аргументов);
  - `it('доска проекта подставляет проект')` → `toHaveBeenCalledWith({ project: 9 })`;
  - `it('личная — без подстановок')` → `toHaveBeenCalledWith()` (AC-4).
- [ ] **Step 5: `CreateTaskModal.defaults.test.tsx` (новый).** Моки — как в `CreateTaskModal.recruitment.test.tsx`: `createTask` из `@/api/tasks` — шпион; справочники `@/api/hr` и `@/api/tasks` отдают проекты 9 и 10, роудмап 31 проекта 9, объект 4, отделы 5, 7, 8, сотрудников 70 и 71 отдела 5. Окно открывается/закрывается перерендером `open`; проверка — по аргументу `createTask` после «Создать» с названием.
  - `it('подстановка другой доски заменяет прошлую')` — 5 → закрыть → 7 → отдел 7 (AC-5).
  - `it('без подстановок нетронутая прошлая очищается, выбор человека остаётся')` — 5 → открыть без → пусто; 5, сменить на 8 → без → 8; проект 9 → без → проект пуст (AC-6).
  - `it('черновик названия переживает смену доски')` (AC-7).
  - `it('после создания перечитывается доска')` — `invalidateQueries` с `{queryKey: ['tasks', 'board']}` и прежними ключами (AC-8).
  - `it('Ctrl+K после доски проекта не тянет её роудмап и объект')` — нет ключей `project`, `roadmap`, `site`, `site_block` (AC-11).
  - `it('смена проекта сбрасывает роудмап и объект, тот же проект — нет')` (AC-12).
  - `it('смена отдела сбрасывает людей, тот же отдел — нет')` (AC-13).
  - `it('повторное открытие с той же доски не сбрасывает правку человека')` — (а) `[5, 7]` + 70; (б) проект 10; (в) подстановка 7 уже выбрана; (г) контроль 8 → `[8]` без людей (AC-13а).
  - `it('вторая задача подряд с той же доски снова получает отдел и проект')` — (а) отдел 5 дважды; (б) `defaultParent=1, defaultProject=9` дважды (AC-13б).
  - `it('роудмап уходит только с проектом')` — «без проекта» → нет `project`, `roadmap`; «привязан» → `project: 9, roadmap: 31` (AC-14).
  - `it('подзадача следующей задачи не тянет проект прошлой')` — `defaultParent=1, defaultProject=9`, роудмап 31 → перерендер `defaultParent=2, defaultProject=undefined` → `parent: 2`, нет `project`, `roadmap` (AC-15).
- [ ] **Step 6: FAIL.** `cd frontend && npx vitest run src/lib/tasks/createTaskDialog.test.tsx src/components/__tests__/Header.test.tsx src/features/tasks/board/__tests__/BoardHeader.test.tsx src/features/tasks/board/__tests__/BoardsPage.test.tsx src/components/tasks/__tests__/CreateTaskModal.defaults.test.tsx`.
- [ ] **Step 7: Реализация** по Interfaces; ключ `tasks.board.createTask` — в `ru` («Общая задача») и `en` («Shared task»).
- [ ] **Step 8: PASS.** Команда Step 6 плюс run-only `src/components/tasks/__tests__/CreateTaskModal.recruitment.test.tsx src/lib/i18n/__tests__/translationKeys.test.ts src/components/hr/__tests__/CardT2SectionDialog.test.tsx src/components/hr/__tests__/EmployeeFormDialog.test.tsx` — зелёные (AC-9).
- [ ] **Step 9: tsc и eslint по файлам** (`grep -E 'createTaskDialog|components/Header|CreateTaskModal|BoardHeader|BoardsPage'`) — не больше, чем после R1.5b; eslint — 0 ошибок, `exhaustive-deps` у эффекта открытия молчит.
- [ ] **Step 10: Commit:**
  ```
  feat(tasks): кнопка «+ Общая задача» на доске — то же окно, что Ctrl+K

  Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
  ```

---

### Task R1.7: «Проекты» — вёрстка на 390, 1024 и 1280 px (п.14)

**Lane:** B. **Depends:** R1.6 (общие словари). Спека §2.7.

**Files:**
- Modify: `frontend/src/pages/hr/HRProjects.tsx`:
  - `:653` → `grid grid-cols-1 gap-6 xl:grid-cols-[22rem_minmax(0,1fr)]`; колонка списка `:655` → `flex min-w-0 flex-col gap-3` (без `lg:w-96 lg:shrink-0`); колонка деталей `:771` → `min-w-0`;
  - фильтры `:674` → `flex flex-wrap gap-2`, у обоих `SelectTrigger` (`:676`, `:689`) — `min-w-[10rem] flex-1`;
  - контейнер карточек `:717` → `+ max-h-[40vh] overflow-y-auto xl:max-h-none xl:overflow-visible`;
  - карточка списка `:728-730`: у названия `min-w-0 truncate` и `title={полное имя}`, у бейджа `shrink-0`;
  - шапка деталей `:779` → `flex flex-wrap items-start justify-between gap-3`; блок названия `:780` → `min-w-0 grow basis-64 break-words` (**не** `flex-1`); группы кнопок `:797`, `:819` → `flex flex-wrap gap-2` (без `shrink-0`);
  - `:774` → `t('tasks.projects.selectHint', 'Выберите проект в списке')`. Сетки `:860`, `:934`, `:1006`, `:1039` не трогать.
- Modify: `frontend/public/locales/ru/translation.json:3335` («Выберите проект в списке»), `frontend/public/locales/en/translation.json:2885` («Pick a project in the list»). Ключи `selectHint` партнёров (`ru:4668`, `en:4218`) и `pickOne` (`ru:2231`) не трогать.
- Modify test: `frontend/src/pages/hr/__tests__/HRProjectsLink.test.tsx`.
- Run-only: `frontend/src/lib/i18n/__tests__/translationKeys.test.ts`, `frontend/src/components/hr/__tests__/CardT2SectionDialog.test.tsx`, `frontend/src/components/hr/__tests__/EmployeeFormDialog.test.tsx`.

- [ ] **Step 1: Тест.** (а) строка `:163` → `queryByText('Выберите проект в списке')` нет (проект выбран по `?board=42`); (б) новый `it('без выбранного проекта показывает подсказку «в списке»')` — `renderWithProviders(<HRProjects />)` без `?board=`, один проект в `fetchProjects` → `getByText('Выберите проект в списке')` есть, `queryByText(/из списка слева/)` — нет (AC-6).
- [ ] **Step 2: FAIL.** `cd frontend && npx vitest run src/pages/hr/__tests__/HRProjectsLink.test.tsx`.
- [ ] **Step 3: Правки** по Files.
- [ ] **Step 4: PASS.** `npx vitest run src/pages/hr/__tests__/HRProjectsLink.test.tsx src/lib/i18n/__tests__/translationKeys.test.ts src/components/hr/__tests__/CardT2SectionDialog.test.tsx src/components/hr/__tests__/EmployeeFormDialog.test.tsx` — зелёные.
- [ ] **Step 5: tsc и eslint по файлам** (`grep -E 'HRProjects'`; `npx eslint -c eslint.ci.config.js src/pages/hr/HRProjects.tsx src/pages/hr/__tests__/HRProjectsLink.test.tsx`) — не больше, чем после R1.6; 0 ошибок.
- [ ] **Step 6: Commit** (контроллер, файлы задачи + `Plans.md`; R1.7 — `cc:WIP`, отступление 2):
  ```
  fix(tasks): «Проекты» не ломаются на ноутбуке и телефоне

  Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
  ```
- [ ] **Step 7 (контроллер, после коммита R1.7, до R1.8): проверка в браузере** (спека §2.7 «Данные и стенд»): `docker compose -f docker-compose.test-local.yml up -d --build`, `./scripts/bpp-e2e-seed.sh`, `http://group.localhost:3000/manage/projects` под `admin`; скрипт Playwright `--project=chromium` (в scratchpad, не в git) подменяет `GET /api/tasks/v1/projects/` через `page.route` (80-символьное название у первого проекта, размножение до 15; без проектов — образец `id: 999999` с пустыми вложенными ответами). Окна 390×844, 1024×768, 1280×800: AC-1 (`scrollWidth <= innerWidth`), AC-2 (кнопки не правее карточки деталей), AC-3 (рядом — только на 1280; ширина блока названия ≥ `Math.min(256, clientWidth строки шапки)` на всех трёх ширинах, прямоугольники названия и кнопок не пересекаются), AC-4 (название в списке с многоточием и `title`, бейдж целиком), AC-5 (15 проектов: `overflowY === 'auto'`, высота ≤ 40 % окна на 1024 и 390, верх деталей `< innerHeight` после клика при `scrollY === 0`; на 1280 `maxHeight === 'none'`). Скриншоты трёх ширин — в отчёт. Все пять критериев прошли на трёх ширинах — `cc:完了 [<коммит>]` у R1.7, после этого R1.8 может стартовать; не прошли — возврат полосе B, исправление в файлах R1.7 (`HRProjects.tsx`, при нужде словари — их в этот момент никто, кроме B, не правит) отдельным коммитом, повтор.

---

### Task R1.8: STRUCTURE.md по итогам волны

**Lane:** A (последней). **Depends:** R1.2, R1.3, R1.5a закоммичены; R1.1 и R1.7 — в `cc:完了` (их проверки в браузере пройдены: R1.1 Step 8, R1.7 Step 7); с R1.7 закоммичены и R1.4, R1.5b, R1.6; живые данные R1.5b (Step 11) посмотрены; полная проверка контроллера (ниже) пройдена. Спека §2.8.

**Перед задачей (контроллер)** — в дереве без незакоммиченных правок: `npx tsc --noEmit -p tsconfig.app.json` (не больше базы R1.0), `npx vitest run` (падения — только из списка R1.0), `npx eslint . -c eslint.ci.config.js` (0 ошибок), `npm run build` (бюджет бандла не превышен — волна впервые тянет `@radix-ui/react-hover-card`); бэкенд — `-m pytest apps/core/tests/test_app_isolation.py apps/access/tests/test_gate.py apps/tasks/tests/test_people.py -q`. Рост или новое падение — сверка по файлам, возврат виновной задаче.

**Files:** Modify `STRUCTURE.md` — только `:717` и `:735`.

- [ ] **Step 1:** `:735` → «`/conference?tab=history` — список встреч (вкладка раздела, компонент `components/conference/ConferenceHistoryList`; `/conference/history` переадресует), `/conference/history/:sessionId` — карточка…», остаток строки прежний.
- [ ] **Step 2:** `:717`, перечень доски: `BoardHeader` — с кнопкой «Общая задача» (общее окно создания — хранилище `lib/tasks/createTaskDialog.ts`, его же открывает Ctrl+K в шапке); `BoardCanvas` — с верхней полосой прокрутки `TopScrollbar` (`components/ui/dual-scroll.tsx`, её же используют таблица задач и Ганты); `boardRoutes` — с `cardUrl` (окно карточки из календаря и «Моих задач»); аватары карточки, окна и ленты — в `PersonHoverCard` (`components/people/`, данные — `GET people?ids=`).
- [ ] **Step 3: Проверка.** `grep -n "conference/history" STRUCTURE.md` — только переадресация и `:sessionId`; `grep -c "ConferenceHistoryList" STRUCTURE.md` ≥ 1 (AC-1); `for w in createTaskDialog dual-scroll PersonHoverCard cardUrl "Общая задача"; do grep -c "$w" STRUCTURE.md; done` — каждое ≥ 1 (AC-2). Других правок в STRUCTURE.md нет (`git diff --stat STRUCTURE.md` — две строки).
- [ ] **Step 4: Commit:**
  ```
  docs(structure): волна 1 доработок — история встреч, общее окно задачи, полоса прокрутки, карточка человека

  Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
  ```

---

### Итог волны (контроллер)

- [ ] Проверки в браузере уже сделаны в своих точках (G-«Проверки в браузере»): R1.1 Step 8, R1.4 Step 9 (AC-11, до R1.5b), R1.7 Step 7 (AC-1…AC-5, до R1.8); R1.5b Step 11 (живые данные, вне DoD) — до R1.8. Здесь контроллер только сверяет, что у R1.1, R1.4 и R1.7 в `Plans.md` стоит `cc:完了 [<коммит>]`, а не `cc:WIP`.
- [ ] Ревью всей волны свежим проверяющим (`superpowers:requesting-code-review` / `harness-review`), исправления — отдельными коммитами в задачи, которым принадлежат файлы.
- [ ] `Plans.md`: все строки R1 — `cc:完了 [<коммит>]`. Пуш и PR — только по отдельной команде пользователя.
