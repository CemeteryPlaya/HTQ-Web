# Доработки по ревью — волна 4 (задачи): план реализации

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Пункты 9, 12 и 13 дизайна.
- Администратор задач выгружает текущий отбор таблицы `/tasks/list` в MS Project одной кнопкой: вся выборка, с календарём, вложенностью, связями и исполнителями.
- Удачную автоматизацию доски можно сохранить личным шаблоном, передать коллеге ссылкой и применить к другой доске через конструктор. Чужие поля, варианты, шаблоны чек-листов, метки и люди при этом не переезжают молча.
- Исполнитель отчитывается о выработке из окна карточки на доске и со страницы `/tasks/daily` (её чинит волна). Руководитель проекта видит выработку рядом с численностью.

**Architecture:** Бэкенд — только `apps.tasks` (плюс `htqweb/logmask.py` и `infra/nginx/default.conf`):
- `services/mspdi_export.py` — чистая сборка MSPDI: `collect(qs)` делает все запросы к БД, `render(data, today)` работает без БД;
- общий помощник `company_guard.no_company_response` для всех новых ручек волны;
- выборка списка и выгрузки — одна: `_task_filters` + `_task_queryset` в `views.py`;
- ручка `projects/<id>/daily-reports`;
- модель `AutomationTemplate` (миграция `tasks/0039`, expand) и сервис `services/automation/templates.py`;
- таблица мест ссылок `catalog.REF_PLACES`: по ней работают и `_collect`, и новая вычистка `strip_foreign`.

Фронт:
- кнопка выгрузки в `HRTasks`;
- блок «Ежедневный отчёт» в окне карточки, починка `/tasks/daily`, вкладка «Выработка»;
- раздел «Мои шаблоны», «Сохранить как шаблон», конструктор с `?template=`, страница общего шаблона;
- маскировка токена в телеметрии и в консоли общего клиента.

Работа делится на две полосы исполнителей A и B с непересекающимися наборами файлов. Исполнители не коммитят. Коммит на задачу контроллер делает после волны: по списку файлов задачи и снимкам общих файлов (G-«Снимки»).

**Tech Stack:** Django 5.2.7 + pytest-django (Python 3.14, корневой `.venv`, Postgres `:55432`), `xml.etree.ElementTree` из стандартной библиотеки; React 18 + Vite + TanStack Query v5 + shadcn/Radix, vitest + @testing-library/react (+ `userEvent`). **Новых npm- и pip-зависимостей нет** (спека G-8): контроллеру ставить в контейнер фронта стенда нечего.

**Источники и старшинство:** [дизайн](2026-11-30-review-fixes-design.md) (решения владельца 30.11, пункты 9, 12, 13) → [спека волны](2026-12-01-review-fixes-wave4-spec.md) (ред. 5, оценка 8,6; номера строк сверены с `sanzhar` @ `7f439a3b`) → этот план. Поведение и критерии приёмки берутся из спеки дословно. Где план кратко пересказывает правило, действует текст спеки; ссылка вида «спека §2.3 п.7» ведёт туда.

План меняет раскладку работы во времени, владение общими файлами и процессные правила проверки и коммита. Это пять отступлений ниже, и **в этих пяти местах главнее план, а не спека**. Других отступлений нет. Сверх них план делает уточнения У-1…У-3: правил спеки они не отменяют, а выбирают одно из допустимых по спеке прочтений или добавляют проверки; У-3 к тому же расширяет набор тестовых файлов R4.5 против списка спеки — это записано там поимённо.
- **У-1 (к G-19).** Спека говорит «список строит из неё страницу» и в скобках сама приравнивает `list_tasks` к `filtered_tasks`. План читает это так: страницу списка строит **прежний** `task_service.list_tasks` с теми же аргументами выборки, что у `_task_queryset`, а не срез `_task_queryset(...)[offset:offset + limit]` (Interfaces R4.1; сторож — `test_list_order_and_queries_unchanged`).
- **У-2 (к §2.2 п.2, §2.5 п.6).** «Отрезок длиннее 93 дней» считается **включительно**: `(date_to − date_from).days + 1 > 93` → 422 на сервере и «запрос не уходит» на фронте. Граничные пары — одни на обе стороны: `2026-09-01…2026-12-02` (93 дня) — можно, `2026-09-01…2026-12-03` (94 дня) — нельзя, один день — 1.
- **У-3 (проверки и тестовые файлы сверх спеки).** Имена тестов, подготовка данных К-2, широкий прогон `apps/tasks/tests/`, статическая сверка моков R4.5 — проверки сверх спеки. Сюда же — **набор тестовых файлов R4.5 шире списка спеки** (§2.5 «Файлы», AC-17, раздел изменений редакции «`CardModal.test.tsx`: разрешена одна правка закрытого мока»). Основа коммита R4.5 по G-14 — список файлов этого плана, а не спеки:
  - (а) в мок `CardModal.test.tsx` дописываются **все восемь** имён-значений, которые `TaskDailyReporting.tsx` (`:38`) и `DailyReportDialog.tsx` (`:33-36`) импортируют из `@/api/tasks`: четыре из AC-17 (`fetchTaskDailyReports`, `fetchVolumeTypes`, `fetchTaskVolumes`, `setTaskVolumes`) плюс `createDailyReport`, `updateDailyReport`, `deleteDailyReport`, `fetchDailyReportRevisions` — окно отчёта, которое открывает блок, импортирует их статически;
  - (б) та же правка мока — в `CardFields.test.tsx` и `BoardsPage.test.tsx`: они тоже рендерят окно карточки на закрытом моке `@/api/tasks` (R4.5 Step 1), и без неё вставленный блок упёрся бы в отсутствующие функции так же, как в `CardModal.test.tsx`;
  - (в) новый `frontend/src/api/__tests__/projectDailyReports.test.ts` — контракт `fetchProjectDailyReports` с ручкой R4.2 (R4.5 Step 5а).

  Правило AC-17 («правка только мока, `it`/`expect` прежние, все тесты файла зелёные») план применяет к каждому из трёх старых файлов; критерии и поведение спеки это не меняет.

Отступления 1–2 действуют поверх строки 18 спеки (абзац «Межполосные зависимости»). Правила «R4.4 начинается после коммита R4.1, R4.5 — после R4.2, R4.6 — после R4.3» и «внутри полосы следующая задача начинает правку только после коммита предыдущей» в этой волне **не действуют**. Вместо них — старт полос с начала волны, порядок коммитов в К-1 и снимки. Возвращаться к строке 18 спеки исполнителю не нужно. Так же шла волна 3.

Пути проверены по дереву `7f439a3b`: все изменяемые и «гоняемые» файлы существуют. Новые помечены «новый». Последняя миграция `tasks` — `0038_recruitment_task_types`. Каталог `.superpowers/` — в `.gitignore:105`.

**Отступления от спеки (пять):**

**1. Полосы идут параллельно с начала волны, а межполосные Depends — это порядок коммитов.** Ни один тест фронта не обращается к живому серверу: vitest мокает API, контракты ручек заданы спекой (§2.1 п.1–3, §2.2 п.1–4, §2.3 п.2–3, п.7). Поэтому полоса B стартует вместе с A сразу после коммита R4.0. Зависимость сохраняется в двух местах:
- контроллер коммитит строго в порядке R4.1 → R4.2 → R4.3 → R4.4 → R4.5 → R4.6: каждая фронтовая задача уходит в историю после бэкенда, на котором стоит;
- проверки в браузере идут только в точке К-2, на закоммиченном дереве обеих полос.

Если исполнитель B видит, что контракт спеки расходится с тем, что делает A (имя поля, код ошибки, форма `removed`), — стоп и вопрос контроллеру. Мок под догадку не подгоняется.

**2. Общие файлы внутри полосы коммитятся по снимкам.** Исполнитель после последней проверки задачи копирует её общие файлы (те, что правит и следующая задача полосы) в `.superpowers/r4-snap/<задача>/<путь в репозитории>`. Контроллер кладёт в индекс коммита задачи именно снимок (G-«Снимки»). Поэтому коммит каждой задачи совпадает с тем деревом, на котором исполнитель гонял её тесты, хотя в рабочем дереве к этому моменту уже лежат правки следующих задач. Это закрывает и урок волны 2: файл задачи, который статически импортирует файл следующей задачи, в коммит не попадёт — у снимка нет чужих кусков. Какой кусок общего файла чей — таблица «Общие файлы внутри полосы».

**3. `cc:完了` у R4.4, R4.5, R4.6 — после проверки в браузере (К-2).** Коммит этих трёх задач идёт со статусом `cc:WIP`, `cc:完了` контроллер ставит после К-2. У R4.1, R4.2, R4.3 браузерной проверки нет: у них `cc:完了` ставится в `Plans.md` перед своим коммитом, **без хеша** — коммит не может нести собственный хеш. Хеши R4.0…R4.6 контроллер дописывает одной правкой в коммите R4.7, после К-2, вместе с `cc:完了` у R4.4–R4.6 (формат `cc:完了 [<хеш8>]`). Строка R4.7 остаётся `cc:完了` без хеша, её хеш — в первом следующем коммите, который правит `Plans.md`.

**4. Правила проверки строже спеки.** Спека G-14 сверяет tsc по путям задачи, а полные проверки ставит «после коммита последней из параллельных задач». План заменяет это так:
- tsc сверяется **по полному числу ошибок** против `tsc.txt` предыдущей задачи B (G-9). У R4.5 полное число обязано упасть минимум на 17 против `R4.4/tsc.txt`, а у `HRDailyReports.tsx` — стать 0. Шаблон путей пропустил бы новые тест-файлы задачи и ошибки у потребителей изменённых типов;
- полные проверки контроллера (К-1) идут **до** коммитов R4.1…R4.6, на дереве обеих полос, а коммиты — по снимкам;
- доработка после снимка — по правилу исправлений И-1…И-3 (G-«Снимки»);
- после R4.3 полоса A гоняет **весь** `apps/tasks/tests/` отдельным скриптом (G-10а). R4.1 переводит `_list_tasks` на новые помощники, а `_collect` правит R4.3 — чужие тесты задач обоих путей должны остаться зелёными. Любая правка `backend/` после этого прогона повторяет его;
- неизменность чужих файлов внутри полосы проверяется контрольными суммами (`exclusive.sha256` у R4.1, R4.2, R4.4, R4.5).

Исполнитель, идущий по командам плана, выполняет и правило спеки: оно слабее.

**5. R4.7 (документация) — в полосе B.** В таблице спеки у R4.7 нет полосы. План отдаёт её B:
- B заканчивает последней (R4.6), поэтому `STRUCTURE.md` описывает уже лежащие в дереве файлы (`TemplatesSection.tsx`, `SharedTemplatePage.tsx`);
- полоса A тяжелее (R4.1 и R4.3 — по XL), и документация её только удлинила бы;
- `API.md`, `STRUCTURE.md`, `CLAUDE.md` не правит ни одна другая задача волны, пересечения файлов нет. pytest R4.7 не нужен (спека §2.7 — `grep`).

---

## Полосы исполнителей

Worktree нет, дерево общее, поэтому полосы разведены **по файлам**: ни один файл (код, тест, словарь, документ, конфиг шлюза) не правится обеими полосами. `Plans.md` не правит ни одна полоса, его ведёт контроллер (спека G-14). Тест-файлы «run» (гоняются без правок) правкой не считаются.

| Полоса | Задачи (порядок исполнения) | Размер | Почему так |
|---|---|---|---|
| **A** | R4.1 → R4.2 → R4.3 | XL + M + XL | Весь бэкенд, шлюз и весь pytest (спека G-10). Общие файлы: `apps/tasks/views.py`, `apps/tasks/urls.py` — у R4.1 и R4.2, `apps/tasks/schemas.py` — у R4.2 и R4.3, по очереди. `company_guard.py` создаёт R4.1, R4.2 и R4.3 его только импортируют |
| **B** | R4.4 → R4.5 → R4.6 → R4.7 | S + L + XL + S | Цепочка общих файлов фронта: словари `frontend/public/locales/{ru,en}/translation.json` (R4.4, R4.5, R4.6) и `frontend/src/api/tasks.ts` (R4.4, R4.5). Всё прочее у каждой задачи своё. R4.7 — последней (отступление 5). pytest не запускает |

Ни одну задачу B нельзя отдать A: R4.4 делит с R4.5 словари и `api/tasks.ts`, R4.5 делит с R4.6 словари. Перевод любой из них в A развёл бы словари по двум полосам. Баланс: A — XL + M + XL, B — S + L + XL + S.

**Межполосные зависимости и точки контроллера** (отступление 1):
- R4.4 коммитится после R4.1 — контракт выгрузки `tasks/export.mspdi.xml`;
- R4.5 коммитится после R4.2 — контракт `projects/<id>/daily-reports`, поля `task_visible` и `comment`;
- R4.6 коммитится после R4.3 — контракт ручек шаблонов, `removed` с `required`, маскировка шлюза и бэкенда;
- R4.7 (B) начинается, когда полоса A закончила R4.3, а полоса B — R4.6 (её собственная предыдущая задача). Коммит R4.7 — последним, после К-2;
- **К-1** — обе полосы закончили R4.1…R4.6. Контроллер делает полную проверку, затем коммиты R4.1…R4.6 по снимкам (G-«Точки контроллера»);
- **К-2** — браузер: спека §2.4 AC-7, §2.5 AC-18, §2.6 AC-24. Начинается после коммитов R4.1…R4.6, когда `git status --porcelain` показывает только `API.md`, `STRUCTURE.md`, `CLAUDE.md` и `Plans.md`.

**Файлы полосы A** (правка или создание; «run» — гоняется без правок):
- R4.1: `backend/apps/tasks/services/mspdi_export.py` (новый), `backend/apps/tasks/company_guard.py` (новый), `backend/apps/tasks/views.py`, `backend/apps/tasks/urls.py`, `backend/apps/tasks/tests/test_mspdi_export.py` (новый); run — `apps/tasks/tests/test_list_scope.py`, `apps/tasks/tests/test_module_gate.py`, `apps/access/tests/test_gate.py`, `apps/core/tests/test_app_isolation.py`.
- R4.2: `backend/apps/tasks/services/daily_report_service.py`, `backend/apps/tasks/schemas.py`, `backend/apps/tasks/views.py`, `backend/apps/tasks/urls.py`, `backend/apps/tasks/tests/test_project_daily_reports_api.py` (новый); run — `apps/tasks/tests/test_daily_reports_api.py`, `apps/tasks/tests/test_project_staff_reports_api.py`, `apps/access/tests/test_gate.py`.
- R4.3: `backend/apps/tasks/models.py`, `backend/apps/tasks/migrations/0039_automation_template.py` (новый), `backend/apps/tasks/schemas.py`, `backend/apps/tasks/services/automation/catalog.py`, `backend/apps/tasks/services/automation/templates.py` (новый), `backend/apps/tasks/views_automation.py`, `backend/apps/tasks/urls_automation.py`, `backend/htqweb/logmask.py`, `infra/nginx/default.conf`, `backend/apps/tasks/tests/test_automation_templates.py` (новый), `backend/apps/tasks/tests/test_automation_ref_places.py` (новый), `backend/apps/tasks/tests/test_automation_template_nginx.py` (новый), `backend/htqweb/tests/test_logmask.py` (дописать); run — все `apps/tasks/tests/test_automation_*.py`, `apps/hr/tests/test_file_share_nginx.py`, `apps/companies/tests/test_models.py` (тоже читает `default.conf`), `apps/access/tests/test_gate.py`, `apps/core/tests/test_app_isolation.py`, затем весь `apps/tasks/tests/` (G-10а).

**Файлы полосы B:**
- R4.4: `frontend/src/api/tasks.ts`, `frontend/src/pages/hr/HRTasks.tsx`, словари, `frontend/src/pages/hr/__tests__/HRTasks.test.tsx` (правка мока + новые `it`), `frontend/src/api/__tests__/tasksExport.test.ts` (новый); run — `src/lib/i18n/__tests__/translationKeys.test.ts`, `src/lib/ux/__tests__/uxContract.test.ts`, `src/features/tasks/board/__tests__/TasksTablePage.test.tsx`.
- R4.5: `frontend/src/components/tasks/TaskDailyReporting.tsx`, `frontend/src/components/tasks/DailyReportDialog.tsx`, `frontend/src/features/tasks/board/card/CardModal.tsx`, `frontend/src/pages/hr/HRDailyReports.tsx`, `frontend/src/pages/hr/HRProjectStaffReports.tsx`, `frontend/src/api/tasks.ts`, `frontend/src/types/tasks.ts`, словари; тесты — `frontend/src/components/tasks/__tests__/TaskDailyReporting.test.tsx` (новый), `frontend/src/features/tasks/board/card/__tests__/CardModalDailyReport.test.tsx` (новый), `frontend/src/features/tasks/board/card/__tests__/CardModal.test.tsx` (только мок, AC-17), `frontend/src/features/tasks/board/card/__tests__/CardFields.test.tsx` и `frontend/src/features/tasks/board/__tests__/BoardsPage.test.tsx` (только мок — они тоже рендерят окно карточки на закрытом моке `@/api/tasks`, см. R4.5 Step 1), `frontend/src/pages/hr/__tests__/HRDailyReports.test.tsx` (новый), `frontend/src/pages/hr/__tests__/HRProjectStaffReports.test.tsx` (новый), `frontend/src/api/__tests__/projectDailyReports.test.ts` (новый — адрес и параметры `fetchProjectDailyReports`); run — `src/pages/hr/__tests__/HRTaskDetailTransfer.test.tsx`, сторож словаря, сторож UX `src/lib/ux/__tests__/uxContract.test.ts`, `HRTasks.test.tsx`, `tasksExport.test.ts`. Служебный скрипт сверки моков — `.superpowers/r4-snap/R4.5/mock-keys.mjs` (не в дереве, Step 1).
- R4.6: `frontend/src/features/tasks/board/automation/api.ts`, `…/automation/types.ts`, `…/automation/phrases.ts`, `…/automation/refs.tsx`, `…/automation/SlotEditor.tsx`, `…/automation/AutomationPage.tsx`, `…/automation/AutomationBuilder.tsx`, `…/automation/AutomationList.tsx`, `…/automation/TemplatesSection.tsx` (новый), `…/automation/SharedTemplatePage.tsx` (новый), `frontend/src/features/tasks/board/boardRoutes.ts`, `frontend/src/app/routing/routeDefinitions.ts`, `frontend/src/app/routing/lazyPages.ts`, `frontend/src/lib/telemetry.ts`, `frontend/src/api/client.ts` (две строки консоли), словари; тесты — `frontend/src/features/tasks/board/automation/__tests__/AutomationTemplates.test.tsx` (новый), `…/automation/__tests__/SharedTemplatePage.test.tsx` (новый), `frontend/src/lib/telemetry.test.ts` (дописать), `frontend/src/api/client.secretUrl.test.ts` (новый); run — `phrases.test.ts`, `AutomationPage.test.tsx`, `AutomationRecipes.test.tsx`, `AutomationSections.test.tsx`, `buttons.test.tsx`, `src/api/client.test.ts`, `src/api/client.forbidden.test.ts`, `src/app/routing/routeDefinitions.test.ts`, `src/components/__tests__/RadixLayerStack.test.tsx`, сторож словаря, сторож UX `src/lib/ux/__tests__/uxContract.test.ts`; потребители `automation/api.ts` и `automation/hooks.ts` вне раздела автоматизации (окно карточки — `card/CardButtonsBlock.tsx`, доска — `BoardButtonsBar` в шапке) — `src/features/tasks/board/card/__tests__/CardModal.test.tsx`, `src/features/tasks/board/card/__tests__/CardFields.test.tsx`, `src/features/tasks/board/card/__tests__/TasksRequestsPanel.test.tsx`, `src/features/tasks/board/__tests__/BoardsPage.test.tsx`, `src/features/tasks/board/__tests__/BoardHeader.test.tsx`.
- R4.7: `API.md`, `STRUCTURE.md`, `CLAUDE.md`.
- словари (R4.4 → R4.5 → R4.6): `frontend/public/locales/ru/translation.json`, `frontend/public/locales/en/translation.json`.

Пересечений между полосами нет. Сверено по спискам:
- `views.py`, `urls.py`, `schemas.py`, `models.py`, `catalog.py`, `logmask.py`, `default.conf` — только A. `api/tasks.ts`, `types/tasks.ts`, `api/client.ts`, `lib/telemetry.ts` — только B.
- `pages/hr/HRTasks.tsx` и `HRTasks.test.tsx` — только R4.4; `CardModal.tsx`, `CardModal.test.tsx`, `CardFields.test.tsx`, `BoardsPage.test.tsx` — правит только R4.5 (R4.6 гоняет `CardModal.test.tsx`, `CardFields.test.tsx`, `BoardsPage.test.tsx` без правок: окно карточки и доска импортируют `automation/api.ts` через `CardButtonsBlock` и `BoardButtonsBar`); `boardRoutes.ts`, `routeDefinitions.ts`, `lazyPages.ts` — только R4.6.
- Словари — только B. `API.md`, `STRUCTURE.md`, `CLAUDE.md` — только R4.7 (B).
- **Одна оговорка — бэкенд-сторож читает фронтовый файл.** `apps/tasks/tests/test_automation_phrases_mirror.py` (run у R4.3) читает `frontend/src/features/tasks/board/automation/phrases.ts`, который параллельно правит R4.6. Сторож ищет только регистрации `phrase('<роль>', '<тип>'`, а R4.6 их не меняет (новые `REQUIRED_MARK`, `unmark` — не фразы), поэтому зелёный при любом состоянии R4.6. Упал — исполнитель A сверяет `git diff -- frontend/src/features/tasks/board/automation/phrases.ts`: изменились строки `phrase(` — это дефект R4.6, сообщение контроллеру, свой код A не трогает. Окончательно сторож гоняет контроллер в К-1.

**Общие файлы внутри полосы — какой кусок чей.** Следующая задача начинает правку файла только после того, как предыдущая прошла свои проверки и сняла снимок (G-«Снимки»):

| Файл | Полоса | Первая задача (снимок) | Вторая (и третья) задача |
|---|---|---|---|
| `apps/tasks/views.py` | A | R4.1: `_task_filters(request) -> tuple[dict, str \| None]` (тело прежнего `try` из `_list_tasks`, `:427-455`, без `offset`/`limit`; бросает `_ParamError`), `_task_queryset(request, filters, tab)`; `_list_tasks` — `offset`/`limit` разбирает сам, остальное через помощники; ручка `export_tasks_mspdi`; импорты `company_guard`, `mspdi_export`, `content_disposition_header` | R4.2: ручка `project_daily_reports` рядом с `_list_project_staff_reports` (`:1047-…`); импорт `company_guard`, если R4.1 импортировал его иначе — не переписывать, а дописать |
| `apps/tasks/urls.py` | A | R4.1: `tasks/export.mspdi.xml` (одно написание) сразу после `tasks/stats` (`:32-33`), до `tasks/<int:task_id>` (`:34`) | R4.2: `projects/<int:project_id>/daily-reports` и `…/daily-reports/` рядом со `staff-board` (`:164-169`) |
| `apps/tasks/schemas.py` | A | R4.2: `ProjectDailyReportRow` рядом с `DailyReportResponse` (`:1761-1779`) | R4.3: `AutomationTemplateFromRuleIn` (`name: str \| None`, ≤ 200, `extra="forbid"`) и схемы вывода шаблона, черновика и общей ссылки, если исполнитель выводит их схемами, — в новом разделе в конце файла |
| `frontend/src/api/tasks.ts` | B | R4.4: `downloadTasksMspdi` рядом с `fetchTasks` (`:726-730`) | R4.5: `fetchProjectDailyReports` в разделе «Ежедневные отчёты» (`:315-…`) |
| словари ru/en | B | R4.4: `tasks.mspdiExport.*` | R4.5 (снимок): `tasks.volumes.emptyAskLead`, `hr.dailyReports.add.*` («+ Отчёт», окно выбора), `tasks.projectStaff.tabs.*`, `tasks.projectStaff.output.*`; R4.6: `tasks.automation.sections.templates`, `tasks.automation.templates.*`, `tasks.automation.keepEmpty.*`, `tasks.automation.shared.*` |

Снимки снимаются:
- R4.1 — `views.py`, `urls.py`;
- R4.2 — `schemas.py`;
- R4.4 — оба словаря, `api/tasks.ts` и полный вывод tsc (база R4.5, G-9);
- R4.5 — оба словаря и полный вывод tsc (база R4.6).

Остальные файлы задач после неё никто не трогает, контроллер берёт их из рабочего дерева. У R4.2 `views.py`/`urls.py` и у R4.5 `api/tasks.ts` — последние в своей цепочке, они тоже идут из дерева.

Контрольные суммы собственных файлов (`exclusive.sha256`) — проверка следующей задачи полосы, что она их не тронула:
- R4.1 — `mspdi_export.py`, `company_guard.py`, `test_mspdi_export.py`; проверяют R4.2 и R4.3 (последний шаг перед сдачей) и контроллер в К-1;
- R4.2 — `daily_report_service.py`, `test_project_daily_reports_api.py` и финальные `views.py`, `urls.py` (R4.2 — последняя в их цепочке, R4.3 их не правит); проверяет R4.3 и контроллер;
- R4.4 — `HRTasks.tsx`, `HRTasks.test.tsx`, `tasksExport.test.ts`; проверяют R4.5, R4.6 и контроллер;
- R4.5 — все файлы задачи, кроме словарей, включая финальный `api/tasks.ts` (R4.6 его не правит); проверяет R4.6 и контроллер.

Без этой проверки правка R4.3 в `company_guard.py` молча ушла бы в коммит R4.1: тот берёт свои файлы из дерева. При доработке задачи по И-1/И-2 её `exclusive.sha256` переснимается той же командой.

Служебные файлы волны (снимки, выводы tsc, контрольные суммы, скрипт и логи широкого прогона R4.3, скрипт сверки моков R4.5 `mock-keys.mjs`) лежат **только** в `.superpowers/r4-snap/<задача>/`. Вне этого каталога, в дереве и в scratchpad исполнителя их нет: иначе `git status --porcelain` не совпадёт с предусловием К-2, а лог рискует попасть в коммит.

---

## Global Constraints

Полный текст — спека §1 (G-1…G-20). Здесь — то, что исполнитель проверяет сам, и правила плана.

- **G-1 Вид.** `/bpp`, `/tender`, `/supplier`, `/signoff`, `/contracts` не меняются. Правятся только экраны `/tasks/*` и общие `components/tasks/TaskDailyReporting.tsx`, `components/tasks/DailyReportDialog.tsx`. Новые пропсы у этих двух необязательны, без них DOM, тексты и поведение на `HRTaskDetail`/`EmployeeTaskDetail` прежние (R4.5 AC-6, AC-11, AC-16). Kit (`components/ui/*`) волна не правит.
- **G-2 Изоляция и гейт.** Межаппочный доступ — только через `apps.<x>.interface`. Календарь выгрузки — **только** `refdata.production_days`, одним вызовом, атрибутом модуля (`from apps.refdata import interface as refdata`). Имена людей — `services/hydration.py`, состав компании — `companies.interface.active_member_ids`. Новые ручки — под `api_view(module="tasks", level=…)` с явным `level=`, в реестр самообслуживания не вносятся (сторожа `test_app_isolation.py`, `test_gate.py`).
- **G-3 Миграция одна** — `tasks/0039_automation_template`, только `CreateModel`. Понадобилась другая — стоп и вопрос.
- **G-4** Новых метрик нет.
- **G-5 Токен и данные.** Сырой токен ссылки на шаблон не пишется в `localStorage`/`sessionStorage`, консоль и телеметрию. Адрес страницы общего шаблона не попадает в `rememberBoard`/`lastBoardUrl`.
- **G-6 Подмены.** Новых подмен в волне **нет** (выключенный `refdata` у выгрузки — 503, имена людей — прежняя деградация `hydration`). Понадобилась — стоп и вопрос. Голого `except Exception` без `fallback` нет.
- **G-7 Тексты.** `t('ключ', 'русский текст по умолчанию')`, ключи — в `ru` и `en`. Словари правит только полоса B, строго по цепочке R4.4 → R4.5 → R4.6, каждая задача в своём пространстве ключей (таблица выше). Статические ключи раздела автоматизации (`${K}.…`) сверяет `phrases.test.ts`.
- **G-8 Зависимости и вид.** Новых npm/pip-пакетов нет, пакетов Radix нет (сторож `RadixLayerStack.test.tsx` зелёный). Файл сохраняется `lib/download.ts::saveBlob`. Сетка с колонками только от брейкпоинта — с `grid-cols-1`. Окна — диалоги kit.
- **G-9 tsc.** `cd /c/Users/User/Desktop/HTQ-Web/frontend && npx tsc --noEmit -p tsconfig.app.json` (не `tsconfig.json`). База на `7f439a3b` — **141 ошибка**, из них 17 — в `pages/hr/HRDailyReports.tsx`. R4.0 перезамеряет и сохраняет полный вывод в `.superpowers/r4-snap/R4.0/tsc.txt`. Сверка — **по полному числу ошибок**: `tsconfig.app.json` включает весь `src`. Фронт правит только полоса B, её задачи идут строго по очереди, поэтому рост полного числа в дереве — всегда вклад текущей задачи B. Команда:
  ```bash
  cd /c/Users/User/Desktop/HTQ-Web/frontend && mkdir -p ../.superpowers/r4-snap/<задача> && npx tsc --noEmit -p tsconfig.app.json > ../.superpowers/r4-snap/<задача>/tsc.txt 2>&1; grep -c "error TS" ../.superpowers/r4-snap/<задача>/tsc.txt
  ```
  Число:
  - R4.4 — **не больше** `R4.0/tsc.txt`;
  - R4.5 — **не больше `R4.4/tsc.txt` минус 17**, и `grep -c "HRDailyReports" ../.superpowers/r4-snap/R4.5/tsc.txt` = 0;
  - R4.6 — **не больше** `R4.5/tsc.txt`.

  Файл `tsc.txt` своей задачи, снятый этой командой последним шагом, — база следующей. Если число выросло, виновную строку ищут сравнением по файлам: `diff <(grep -o '^src/[^(]*' <база> | sort | uniq -c) <(grep -o '^src/[^(]*' <своё> | sort | uniq -c)`. Новые ошибки исправляются в файлах своей задачи.
- **G-10 pytest.** Только полоса A и контроллер: `cd /c/Users/User/Desktop/HTQ-Web/backend && ../.venv/Scripts/python.exe -m pytest <файлы> -q`, Postgres `:55432` (`docker compose -f docker-compose.test-local.yml up -d db`; если Docker Desktop запускается, дождаться `docker info`). Два pytest одновременно не запускать. Замеры числа запросов — после прогревочного вызова (кэш `ServiceStatus` 5 с, `apps/users/tests/test_interface.py:124-132`). Потоковый тест (R4.3 AC-14) — `@pytest.mark.django_db(transaction=True)`, ожидание через `Event.wait(timeout=5)`, каждый поток закрывает своё соединение (`connection.close()` в `finally`). Тесты ручек — с заголовком компании и ролью (`apps/tasks/tests/helpers.py::auth`, `token`, `admin_token`; `org_fixtures.as_user`).
- **G-10а Широкий прогон** (отступление 4). Весь `apps/tasks/tests/` плюс `htqweb/tests/test_logmask.py`, `apps/hr/tests/test_file_share_nginx.py`, `apps/companies/tests/test_models.py`, `apps/refdata/tests/` — в R4.3 Step 12, **отдельным скриптом** (прогон дольше 10 минут, CLAUDE.md):
  ```bash
  cd /c/Users/User/Desktop/HTQ-Web && mkdir -p .superpowers/r4-snap/R4.3 && cat > .superpowers/r4-snap/R4.3/wide.sh <<'SH'
  #!/usr/bin/env bash
  cd /c/Users/User/Desktop/HTQ-Web/backend
  ../.venv/Scripts/python.exe -m pytest apps/tasks/tests/ htqweb/tests/test_logmask.py apps/hr/tests/test_file_share_nginx.py apps/companies/tests/test_models.py apps/refdata/tests/ -q -p no:cacheprovider
  echo "EXIT=$?"
  SH
  N=1; nohup bash .superpowers/r4-snap/R4.3/wide.sh > .superpowers/r4-snap/R4.3/wide-$N.log 2>&1 &
  ```
  Конец ждать по строке `EXIT=` в логе (Monitor с `until grep -q '^EXIT=' …`), не фоновой командой инструмента. Итог — `EXIT=0`. **Любая правка файла `backend/` после этого шага** (доработка R4.1–R4.3 по И-1…И-3, правка по ревью) повторяет прогон тем же `wide.sh` с логом `wide-<n+1>.log`. Набор pytest контроллера в К-1 его не заменяет.
- **G-11 Git.** Ветки, worktree, `git add/commit/stash/reset/checkout` — нельзя, коммитит контроллер. Сообщение коммита оканчивается строкой `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- **G-12 Известные падения vitest** — ровно то, что замерил R4.0 (список в его коммите и в строке R4.0). Любое другое падение — своё. Файлы из `frontend/ci-known-failures.txt` волна не трогает. Задачи, правящие словари (R4.4, R4.5, R4.6), гоняют сторож `src/lib/i18n/__tests__/translationKeys.test.ts`.
- **G-12а Сторож UX — в каждой фронтовой задаче, а не только в К-1.** `src/lib/ux/__tests__/uxContract.test.ts` проверяет, что `onError` идёт только через `lib/apiError` (`:104`), что у селекта и у Popover/Command есть объяснение пустого списка (`:130`, `:194`) и что нативного поля даты нет (`:173`). Ровно такие места добавляют R4.4 (тост ошибки выгрузки), R4.5 (окно выбора «+ Отчёт» с поиском, период «с — по») и R4.6 («Мои шаблоны», окна шаблонов). В волне 3 этот сторож поймал дефект только на полном vitest К-1, а для R4.4 и R4.5 со снимками это сразу И-3. Поэтому он стоит в PASS-прогоне каждой из трёх задач (R4.4 Step 5, R4.5 Step 8, R4.6 Step 7). Ожидание — **падают только тесты из списка R4.0** (поимённо, R4.0 Step 2 записывает падения `uxContract.test.ts` отдельной строкой; в хвостах фазы K в `Plans.md` записано давнее падение «нативного поля даты» в `features/bpp/projects` — есть ли оно сейчас, скажет R4.0). Новое падение, называющее файл задачи, — дефект своей задачи, исправляется до снимка. Период «с — по» и прочие даты — только `DateInput` из `@/components/ui/date-input` (как уже в `HRProjectStaffReports.tsx:26`, `HRDailyReports.tsx:12`); пустые списки — `CommandEmpty` / `length === 0` с текстом; ошибки — `reportApiError`.
- **G-13 Expand/contract.** Новая таблица без `migrate_companies` на бою дала бы 500 у всех компаний: в DoD R4.3 — `makemigrations --check --dry-run`, шаг выкатки записывает R4.7 (CLAUDE.md).
- **G-14 Проверки в общем дереве.** vitest — **поимённо по тест-файлам задачи** (списки ниже), не каталогом. tsc — по полному числу (G-9), eslint — по файлам задачи явной командой задачи. Полные tsc / vitest / eslint / `npm run build` / pytest сторожей — у контроллера в К-1. Коммит задачи контроллер собирает строго по её списку файлов, по снимкам общих файлов и с `Plans.md` (`git add <пути>`, не `-A`). Исполнитель `Plans.md` не правит, числа для него отдаёт в отчёте.
- **G-15 eslint.** Перед сдачей фронтовой задачи: `cd /c/Users/User/Desktop/HTQ-Web/frontend && npx eslint -c eslint.ci.config.js <файлы задачи, включая тест-файлы>` — **0 ошибок**, новых предупреждений `react-hooks/*` нет. Новый хук-код — `useQuery` шаблонов в `AutomationPage` (до любого раннего `return`, как прочие хуки страницы; `enabled` — только раздел `templates` или конструктор с `?template=`, спека §2.6 п.3, см. Interfaces R4.6), загрузка черновика в `AutomationBuilder` после `refs.ready`.
- **G-16 Секрет в пути** маскируется в трёх журналах: шлюз (`map` **и** свой `location` с журналом `tender_portal`) и бэкенд — R4.3; телеметрия и две строки консоли `api/client.ts` — R4.6. Хвост `/copy` остаётся виден, соседние пути (`automation-templates/<id>/share`, `boards/automation/<id>`) не маскируются.
- **G-17 Токен** — `secrets.token_urlsafe(32)`, в базе только SHA-256 hex, сырой отдаётся один раз, сервер отдаёт только относительный `path`, адрес собирает фронт из `window.location.origin`. Любой отказ по токену — один и тот же 404.
- **G-18 `REF_PLACES`** — одна таблица мест ссылок (спека §2.3 п.7, 25 строк дословно). Её читают и `_collect` (над моделями), и `strip_foreign` (над нормализованным JSON) через один помощник `_param(step, name)`. Второго списка мест нет.
- **G-19 Одна выборка** у списка, подсчёта предела и файла выгрузки — `_task_queryset(request, filters, tab)` с вкладкой `extra_q`. Поведение списка не меняется (`test_list_scope.py` без правок). Страницу списка строит прежний `list_tasks` с теми же аргументами выборки (уточнение У-1).
- **G-20 Сначала компания.** Новые ручки волны первой строкой тела зовут `company_guard.no_company_response(request)` — до разбора параметров и тела и до любого SQL. `api_view(body=…)` они не объявляют: тело разбирается после проверки (`schemas.<…>.model_validate_json(request.body)`, ошибка — 422). Тест — `CaptureQueriesContext` без SQL с `"tasks_`.
- **Таймеры во vitest.** `vi.useFakeTimers({ shouldAdvanceTime: true })` или `await vi.advanceTimersByTimeAsync(…)` (образец `src/features/bpp/bank/ReconResult.test.tsx:289`). Ответ react-query v5 приходит через `setTimeout(0)`, поэтому перед проверкой — `await vi.advanceTimersByTimeAsync(0)`. Системная дата (R4.4 AC-1) — `vi.setSystemTime(new Date('2026-12-01T12:00:00'))`. После теста — `vi.useRealTimers()`.
- **Снимки (отступление 2).** Каталог — `.superpowers/r4-snap/<задача>/`, внутри — путь от корня репозитория. Снимок снимается **последним шагом задачи**, после зелёных проверок и до первой правки следующей:
  ```bash
  cd /c/Users/User/Desktop/HTQ-Web && T=R4.1 && for f in backend/apps/tasks/views.py backend/apps/tasks/urls.py; do mkdir -p ".superpowers/r4-snap/$T/$(dirname "$f")" && cp "$f" ".superpowers/r4-snap/$T/$f"; done
  ```
  **Правило исправлений (И-1…И-3, отступление 4).** Одно правило для доработки задачи после её снимка — в полосе, в К-1 и после К-1:
  - **И-1. Задача ещё в полосе, следующая задача её общий файл не правила.** Исполнитель исправляет, гоняет тесты задачи заново, переснимает снимок (и `tsc.txt`, `exclusive.sha256`, если они у задачи есть).
  - **И-2. Задача без снимка в К-1, исправление — только в её кусках.** Задачи без снимка — R4.3 и R4.6 (последние в своих цепочках): все их файлы контроллер берёт из рабочего дерева. Исправление лежит только в собственных файлах задачи и в её куске общего файла по таблице «Общие файлы внутри полосы». Тогда правка идёт до коммита задачи: тесты задачи заново, коммит несёт исправление.
  - **И-3. Всё остальное.** Это дефект в задаче со снимком (R4.1, R4.2, R4.4, R4.5) — в любом её файле, общем или нет. Сюда же — исправление, которое задевает кусок задачи со снимком, даже если найдено при проверке R4.3 или R4.6. Порядок:
    1. Контроллер **сначала** коммитит R4.1…R4.6 как есть: каждый — по снимку или из дерева, то есть то дерево, на котором прошли тесты задачи.
    2. До этих коммитов рабочее дерево по затронутым файлам не трогают, снимки не переснимают. Иначе правка молча попала бы в коммит R4.2/R4.3/R4.5/R4.6, которые берут последний кусок общего файла из дерева.
    3. Только после этого исполнитель полосы правит, контроллер коммитит отдельный `fix(<область>): …` (файлы — из дерева, `Plans.md` не меняется).
    4. После этого — повтор К-1 полностью.

  После любой правки `backend/` по И-1…И-3 — повтор широкого прогона (G-10а).

  Контроллер коммитит задачу так (Git Bash; `--path` применяет к снимку атрибуты настоящего пути — `* text=auto`, `core.autocrlf=true`):
  ```bash
  cd /c/Users/User/Desktop/HTQ-Web && T=R4.1; S=.superpowers/r4-snap/$T
  git add <файлы задачи без общих> Plans.md
  for f in <общие файлы задачи со снимком>; do
    git update-index --add --cacheinfo "100644,$(git hash-object -w --path="$f" "$S/$f"),$f"
  done
  git diff --cached --name-only   # ровно список задачи + Plans.md
  git commit -F <файл сообщения>
  ```
  Последняя в цепочке задача (R4.2 для `views.py`/`urls.py`, R4.3 для `schemas.py`, R4.5 для `api/tasks.ts`, R4.6 для словарей) берёт файл из рабочего дерева обычным `git add`. Поэтому до её коммита в дереве не должно быть исправлений чужих кусков (И-3). После всех коммитов волны `git diff HEAD -- backend/apps/tasks/views.py backend/apps/tasks/urls.py backend/apps/tasks/schemas.py frontend/src/api/tasks.ts frontend/public/locales` пуст, иначе — расхождение снимка и дерева, стоп.
- **Точки контроллера.** Их делает **контроллер**, не исполнитель. Шаги помечены «(контроллер)». Браузер — стенд `docker-compose.test-local.yml`, Chromium на Windows (`--project=chromium`, Edge на машине нет).

  | Точка | Что | Когда | Предусловие | Статус |
  |---|---|---|---|---|
  | **К-1** | полные `npx tsc --noEmit -p tsconfig.app.json` (не больше `R4.6/tsc.txt` и не больше `R4.0` минус 17), `npx vitest run` (падения только из списка R4.0), `npx eslint . -c eslint.ci.config.js` (0 ошибок), `npm run build` (бюджет не превышен, `totalJS`/`totalAssets` — в отчёт); pytest сторожей и тестов волны (команда — в Task R4.7, «Перед коммитом»); `makemigrations --check --dry-run`; затем коммиты R4.1…R4.6 по порядку и по снимкам | обе полосы закончили R4.1…R4.6 и сдали отчёты; R4.7 может идти — её файлы проверок не меняют | все снимки на месте: R4.1 — 2 файла + `exclusive.sha256`, R4.2 — 1 + `exclusive.sha256`, R4.4 — 3 + `tsc.txt` + `exclusive.sha256`, R4.5 — 2 + `tsc.txt` + `exclusive.sha256`, R4.6 — `tsc.txt`; `cd /c/Users/User/Desktop/HTQ-Web && sha256sum -c .superpowers/r4-snap/R4.{1,2,4,5}/exclusive.sha256` — все `OK` (пути внутри сумм — от корня репозитория); лог `wide-<n>.log` последнего широкого прогона R4.3 — `EXIT=0` и новее последней правки `backend/` | R4.1–R4.3 — `cc:完了` без хеша перед своим коммитом; R4.4–R4.6 — коммит со статусом `cc:WIP` (отступление 3) |
  | **К-2** | браузер: спека §2.4 AC-7, §2.5 AC-18, §2.6 AC-24 | после коммитов R4.1…R4.6 (и `fix(…)` по И-3, если были), до коммита R4.7 | `git status --porcelain` — только `API.md`, `STRUCTURE.md`, `CLAUDE.md`, `Plans.md`; по «Подготовке данных для К-2»: стенд пересобран (шаг 1), данные засеяны до любой проверки путей (шаг 2), `migrate_companies` после сида (шаг 3), перезапуск, предпроверка компании — три `True`, метка хоста и `ok` — затем метка хоста в заголовке `X-HTQ-Company`, непустой токен и 200 на новых путях (шаг 4), пробник вывел все строки не `None` без сработавшего `assert` (шаг 5) | после прохождения — `cc:完了` у R4.4, R4.5, R4.6; хеши R4.0…R4.6 — в коммите R4.7 |

  **К-1: падение.** Новое падение или рост ошибок tsc — сверка по файлам (для tsc — `diff` из G-9). Виновная задача возвращается своей полосе, исправление — строго по И-1…И-3. Правка `backend/` — повтор широкого прогона (G-10а).

  **Подготовка данных для К-2** (контроллер). Скрипты идемпотентны; ошибка скрипта — стоп и вопрос владельцу. Данные стенда руками в обход сервисов не правятся: единственная запись пробника ниже — наблюдатель задачи, и она идёт сервисом `task_service.add_watcher` (`services/task_service.py:1098`), а не прямым ORM.
  1. `docker compose -f docker-compose.test-local.yml up -d --build` — стенд на коде волны.
  2. **Сначала данные, потом проверка путей.** `./scripts/bpp-e2e-seed.sh` (через `seed_group_demo` заводит и компанию `hi-tech-group`, если её нет; пилот — `http://group.localhost:3000`), затем `docker exec htqweb-local-backend-web-1 python manage.py seed_tasks_demo --company hi-tech-group` (задачи с датами, связями, объёмами и отчётами). На свежих томах до этого шага компании нет, и любая проверка путей дала бы 403/404 не из-за кода. Сид ставит пилоту псевдоним хоста `group` (`bpp-e2e-seed.sh:61-70`, `E2E_HOST_LABEL`), а у компании с псевдонимом адрес по слагу отвечает 404 (`companies.interface.resolve_host_label` ищет по слагу только компании без псевдонима). Поэтому в заголовке `X-HTQ-Company` ниже — **метка хоста** (`subdomain`, если задан, иначе слаг), а не слаг; в коде (`use_company`, `user_may_enter_company`, claim токена) — по-прежнему слаг `hi-tech-group`.
  3. `docker exec htqweb-local-backend-web-1 python manage.py migrate_companies` — после сида, чтобы схема `co_hi_tech_group` уже была; в выводе `tasks.0039_automation_template` применена (или уже применена) во всех схемах компаний. Команда идемпотентна.
  4. **Перезапуск, предпроверка компании и проверка, что стенд идёт на новом коде.** `runserver` стенда не видит правок через монтирование Windows (итог волны 3 в `Plans.md`), поэтому — `docker restart htqweb-local-backend-web-1`. Затем предпроверка (только чтение):
     ```bash
     docker exec -i htqweb-local-backend-web-1 python manage.py shell <<'PY'
     from django.contrib.auth import get_user_model
     from htqweb.tenancy.db import use_company
     from apps.companies import interface as companies
     C = "hi-tech-group"
     a = get_user_model().objects.get(username="admin")
     print("company active:", C in companies.active_company_slugs(fresh=True))
     print("schema:", companies.schema_exists(C))
     print("admin may enter:", companies.user_may_enter_company(a.pk, C))
     row = companies.get_company(C)
     print("host label:", row and (row["subdomain"] or row["slug"]))   # ожидается group (псевдоним сида)
     with use_company(C):
         from apps.tasks.models import AutomationTemplate
         AutomationTemplate.objects.exists()          # нет таблицы — исключение
     print("tasks_0039 table: ok")
     PY
     ```
     Первые три строки — `True`, `host label` — непустая метка (после сида — `group`), последняя — `ok`. Любое `False`, `None` или исключение — это не «старый код», а данные или миграция стенда: стоп и вопрос владельцу (повторять перезапуск бессмысленно). Только после этого — пути (Git Bash, из корня репозитория). Метка берётся из базы тем же правилом, что в предпроверке, а токен проверяется на пустоту **до** цикла: пустой токен дал бы 401/404 на всех путях не из-за кода.
     ```bash
     L=$(docker exec htqweb-local-backend-web-1 python manage.py shell -c \
       "from apps.companies import interface as c; r = c.get_company('hi-tech-group'); print(r['subdomain'] or r['slug'])" | tail -n 1 | tr -d '\r')
     test -n "$L" || { echo "STOP: нет метки хоста"; exit 1; }
     echo "host label: $L"                       # то же, что в предпроверке
     H="X-HTQ-Company: $L"
     TOKEN=$(curl -s -X POST http://localhost:8000/api/users/v1/token/ -H "$H" -H 'Content-Type: application/json' \
       -d '{"email":"admin","password":"admin12345"}' | .venv/Scripts/python.exe -c "import sys,json
     try: print(json.load(sys.stdin).get('access') or '')
     except ValueError: print('')")
     test -n "$TOKEN" || { echo "STOP: токен не выдан (метка $L)"; exit 1; }
     for p in tasks/export.mspdi.xml automation-templates; do
       curl -s -o /dev/null -w "$p %{http_code}\n" -H "$H" -H "Authorization: Bearer $TOKEN" "http://localhost:8000/api/tasks/v1/$p"
     done
     ```
     `STOP` до цикла — стоп и вопрос владельцу (это данные или вход, не код волны; перезапуск не повторяется). Ожидается `tasks/export.mspdi.xml 200` и `automation-templates 200`. При пройденной предпроверке **и выданном токене** `404` значит одно — стенд на старом коде: повторить `docker restart` один раз (снова `404` — стоп и вопрос). `503`/`500`/`403`/`401` — стоп и вопрос. После шага 5 — то же для `projects/<P>/daily-reports?date_from=<lo>&date_to=<hi>` с проектом и периодом из пробника, тем же `$H` и `$TOKEN` (`200`; переменные оболочки между вызовами не живут — в новом вызове повторить строки блока до цикла вместе с обеими проверками `test -n`). В браузере пилот — `http://group.localhost:3000` (`<метка>.localhost:3000`).
  5. **Пробник учёток, задач и периода.** Только чтение, кроме одного `add_watcher`. Каждого участника он выбирает **проверкой права**, **проверкой пароля стенда** и **проверкой входа в пилот**, а не первым `pk`: `demo12345` — пароль только у учёток сидов, учётка, заведённая раньше сида, могла получить другой (CLAUDE.md, e2e канбана); а членство без входа (`login_allowed=False`) не даёт токена на поддомен пилота — `login_ok` зовёт `companies.user_may_enter_company(uid, C)`, как предпроверка для `admin`.
     ```bash
     docker exec -i htqweb-local-backend-web-1 python manage.py shell <<'PY'
     from django.contrib.auth import get_user_model
     from django.http import Http404
     from django.utils import timezone
     from htqweb.authn.payload import TokenPayload
     from htqweb.tenancy.db import use_company
     from apps.access import interface as access
     from apps.companies import interface as companies
     from apps.hr import interface as hr
     from apps.hr.models import Department
     from apps.tasks.models import DailyReport, Project, Task
     from apps.tasks.services import board_scope, project_service, task_scope, task_service
     C, U, OK, PW = "hi-tech-group", get_user_model(), ("read", "write", "admin"), "demo12345"
     today = timezone.localdate()
     def name(uid): return U.objects.filter(pk=uid).values_list("username", flat=True).first()
     def login_ok(uid):
         # учётка есть, активна, входит паролем стенда И может войти именно в пилот:
         # членство с login_allowed=True (участник без входа — ensure_company_membership
         # при делегировании БЗО — токена на group.localhost не получит)
         u = U.objects.filter(pk=uid).first()
         return (u is not None and u.is_active and u.check_password(PW)
                 and companies.user_may_enter_company(uid, C))
     def tok(uid):
         u = U.objects.get(pk=uid)
         return TokenPayload(user_id=uid, exp=0, username=u.username, company=C,
                             is_staff=u.is_staff, is_superuser=u.is_superuser)
     def scope(uid): return task_scope.build(tok(uid), C)
     def level(uid, m): return access.permission_level(tok(uid), m, C)
     with use_company(C):
         # §2.6 AC-24, AC-36: главы A и B — два РАЗНЫХ человека, поддеревья не пересекаются,
         # ни один не администратор и не видит отдел другого (доски чужого отдела у него нет).
         depts = list(Department.objects.filter(is_active=True, manager__isnull=False,
                      manager__user_id__isnull=False, manager__status="active",
                      manager__is_deleted=False).select_related("manager").order_by("pk"))
         sub = hr.department_subtree_ids([d.pk for d in depts])
         pair = None
         for a in depts:
             for b in depts:
                 ua, ub = a.manager.user_id, b.manager.user_id
                 if a.pk >= b.pk or ua == ub or not login_ok(ua) or not login_ok(ub):
                     continue
                 if b.pk in sub.get(a.pk, ()) or a.pk in sub.get(b.pk, ()):
                     continue
                 sa, sb = scope(ua), scope(ub)
                 if sa.elevated or sb.elevated or sa.all_departments or sb.all_departments:
                     continue
                 if a.pk in sb.department_ids or b.pk in sa.department_ids:
                     continue
                 pair = (a, b); break
             if pair: break
         print("heads A/B:", pair and [(d.pk, d.name, d.manager.user_id, name(d.manager.user_id)) for d in pair])
         # §2.5 AC-18: проект, чей владелец — не администратор, с hr:read (гейт /tasks/project-daily,
         # routeDefinitions.ts:117) и tasks:read, видит проект и имеет за период отчёты задач,
         # которые он НЕ ВИДИТ (task_visible: false — ключ без ссылки), а не просто «где он не участник»:
         # visibility_q открывает ему ещё задачи его отделов, все отделы (tasks.departments.all)
         # и задачи досок «Проектов» (project.board). В том же проекте — задача с объёмом и задача
         # без объёма у одного исполнителя.
         found = None
         for p in Project.objects.filter(owner_id__isnull=False).order_by("pk"):
             ow = p.owner_id
             if not login_ok(ow) or tok(ow).is_elevated or level(ow, "hr") not in OK or level(ow, "tasks") not in OK:
                 continue
             so = scope(ow)
             vis = task_service.visibility_q(so)
             if vis is None:                        # видит всё — невидимых задач у него нет
                 continue
             if board_scope.covers(so.board_refs, p.project_ref):
                 continue                           # доска этого проекта открывает ему все его задачи
             try:
                 project_service.get_project(p.pk, **project_service.visibility_for(so))
             except Http404:
                 continue
             seen = Task.objects.filter(vis).values("pk")
             rows = list(DailyReport.objects.filter(task__project=p, is_deleted=False, task__is_deleted=False)
                         .exclude(task__in=seen).values_list("work_date", "task_id", "task__key"))
             rows.sort(key=lambda r: (abs((r[0] - today).days), r[2]))
             if not rows:
                 continue
             d, foreign_id, foreign_key = rows[0]
             assert not task_service.visible_ids({foreign_id}, so), "foreign task видна владельцу"
             lo, hi = min(d, today), max(d, today)
             if (hi - lo).days + 1 > 93:            # У-2: длина включительно
                 continue
             t = (Task.objects.filter(project=p, is_deleted=False, volumes__isnull=False, assignee_id__isnull=False)
                  .exclude(assignee_id=ow).exclude(status__in=("done", "cancelled")).distinct().order_by("pk").first())
             if t is None or not login_ok(t.assignee_id):
                 continue
             bare = (Task.objects.filter(project=p, is_deleted=False, volumes__isnull=True, assignee_id=t.assignee_id)
                     .exclude(status__in=("done", "cancelled")).order_by("pk").first())
             if bare is None:
                 continue
             found = (p, t, bare, lo, hi, foreign_key); break
         if found:
             p, t, bare, lo, hi, foreign_key = found
             print("project:", p.pk, "owner", p.owner_id, name(p.owner_id), "period", lo, hi, "foreign task", foreign_key)
             print("task:", t.pk, t.key, "assignee", t.assignee_id, name(t.assignee_id))
             print("task without volumes:", bare.pk, bare.key)
             # Наблюдатель задачи БЕЗ объёмов, у которого can.soft_edit = false (не участник с правом
             # отчёта, не глава отдела задачи или выше, не администратор), — подсказка «попросите руководителя».
             w = None
             for uid in companies.active_member_ids(C):
                 if uid in (p.owner_id, t.assignee_id) or not login_ok(uid):
                     continue
                 if tok(uid).is_elevated or level(uid, "tasks") not in OK:
                     continue
                 if task_service.can_progress(bare, scope(uid)):
                     continue
                 w = uid; break
             if w is not None:
                 task_service.add_watcher(bare.pk, w)          # единственная запись пробника
                 assert not task_service.can_progress(Task.objects.get(pk=bare.pk), scope(w))
             print("watcher:", w, w and name(w))
         else:
             print("project: None")
     PY
     ```
     Что проверить в выводе. Всё должно быть не `None`, а `assert` не должен сработать; иначе — стоп и вопрос владельцу, роли, пароли и данные руками не дописываются:
     - `heads A/B` — два отдела с главами-учётками: разные люди, оба входят паролем `demo12345` в пилот (членство со входом), поддеревья не пересекаются, ни один не видит отдел другого. Это главы A и B для §2.6 AC-24;
     - `project` — проект и его владелец (не администратор, с `hr:read` и `tasks:read`, видит проект, но не через доску этого проекта, входит паролем `demo12345` в пилот (членство со входом)), **период** `lo … hi` (не длиннее 93 дней включительно, включает сегодня) и ключ `foreign task` — задачи с отчётом в этом периоде, которую владелец **не видит** (`visible_ids` пуст, поэтому на вкладке у неё ключ без ссылки). Этот период ставится на вкладке «Выработка» в К-2 (§2.5 AC-18);
     - `task` — задача этого проекта с объёмом, её исполнитель входит паролем `demo12345` в пилот (членство со входом); `task without volumes` — задача того же исполнителя без объёмов (у исполнителя в окне — редактор объёма);
     - `watcher` — наблюдатель задачи **без объёмов**, входит паролем `demo12345` в пилот (членство со входом), у него `can_progress` ложно и после выдачи наблюдения (в окне — «попросите руководителя»).
  6. Вход `admin` / `admin12345` — администратор задач для §2.4 AC-7.

  **К-2 не прошла.** Коммиты R4.1…R4.6 к этому моменту сделаны, поэтому исправление всегда идёт по И-3, шаг 3: правка в файлах этой задачи, отдельный коммит `fix(<область>): …`. Затем — повтор К-1 по проверкам, которые задевает правка (для `backend/` — и широкий прогон), повтор К-2 по той части, что падала, и `cc:完了`.

## Review Focus

Полный список — спека §4 (пункты 0–15). Каждый закреплён тестом задачи, которой он принадлежит:

0. **Строение MSPDI** (§4.0) — R4.1 `test_raw_bytes_single_default_namespace`, `test_element_order_matches_schema_table`, `test_outline_hierarchy`.
1. **Даты задачи** (§4.1) — R4.1 `test_task_dates`, `test_non_working_days`, `test_estimate_out_of_range`, `test_percent_complete_and_active`.
2. **Календарь и согласованность** (§4.2) — R4.1 `test_duration_matches_file_calendar`, `test_calendar_exceptions`, `test_production_days_called_once_with_window`, `test_empty_window_skips_calendar`, `test_refdata_disabled`.
3. **Иерархия** (§4.3) — R4.1 `test_outline_hierarchy`, `test_parent_outside_selection`, `test_parent_loops`, `test_row_order`, `test_render_deep_chain_without_recursion`.
4. **Связи** (§4.4) — R4.1 `test_blocks_with_mirror_one_link` … `test_cycles_keep_forward_edges_only`.
5. **Текст и кодировка** (§4.5) — R4.1 `test_name_trim_escape_and_control_chars`, `test_resources_and_assignments`, `test_namesakes_order_deterministic`.
5а. **Края и масштаб** (§4.5а) — R4.1 `test_date_edges_no_overflow`, `test_render_5000_tasks_under_10s`, `test_working_day_helpers_match_naive`.
6. **Отбор и права выгрузки** (§4.6) — R4.1 `test_filters_match_list`, `test_visibility_matches_list`, `test_no_pagination_offset_limit_ignored`, `test_export_limit_counts_with_tab`, `test_export_requires_tasks_admin`, `test_no_company_403_before_sql`, `test_query_count_constant`; список после перевода на помощники — `test_list_default_page_unchanged`, `test_list_order_and_queries_unchanged` (порядок `-created_at`, первая ошибка — `offset`, число SQL не растёт).
7. **Выработка проекта** (§4.7) — R4.2 `test_project_daily_reports_api.py` целиком; длина периода — включительно, граничные пары `2026-09-01…2026-12-02` / `…2026-12-03` одни у сервера и фронта (У-2).
8. **Шаблоны: чей и по ссылке** (§4.8) — R4.3 `test_to_template_*`, `test_share_*`, `test_shared_other_company_404`, `test_limit_race_two_threads`, `test_hash_never_returned`.
9. **Черновик для доски** (§4.9) — R4.3 `test_draft_*`, `test_collect_unchanged_snapshot`, `test_automation_ref_places.py`.
10. **Маскировка** (§4.10) — R4.3 `test_logmask.py` (новые), `test_automation_template_nginx.py`; R4.6 `telemetry.test.ts`, `client.secretUrl.test.ts`.
10а. **Выгрузка в интерфейсе** (§4.10а) — R4.4 `tasksExport.test.ts`, новые `it` в `HRTasks.test.tsx`.
11. **Отчёт в окне карточки** (§4.11) — R4.5 `CardModalDailyReport.test.tsx`, `TaskDailyReporting.test.tsx`; моки всех трёх файлов, рендерящих окно на закрытом моке `@/api/tasks` (`CardModal.test.tsx`, `CardFields.test.tsx`, `BoardsPage.test.tsx`), дополнены заранее (R4.5 Step 1); полнота моков всех тестов окна и страниц доказывается статической сверкой импортов `@/api/tasks` с текстом мока (`mock-keys.mjs`, R4.5 Step 1 и Step 8), а не поиском сообщения в выводе vitest; новые тесты страниц мокают `TasksLayout`, `usePermissions`, `useActiveProfile`, `@/api/client` закрыто и проверяют `toHaveBeenCalledWith` у загрузок окна.
12. **`/tasks/daily`** (§4.12) — R4.5 `HRDailyReports.test.tsx`; tsc у файла — 0.
13. **Вкладка «Выработка»** (§4.13) — R4.5 `HRProjectStaffReports.test.tsx`; адрес и параметры `fetchProjectDailyReports` — `projectDailyReports.test.ts` на моке `@/api/client`.
14. **Шаблоны в интерфейсе** (§4.14) — R4.6 `AutomationTemplates.test.tsx`, `SharedTemplatePage.test.tsx` (в т.ч. страница внутри `TasksLayout`), `client.secretUrl.test.ts`; потребители `automation/api.ts` вне раздела (`CardModal`, `CardFields`, `TasksRequestsPanel`, `BoardsPage`, `BoardHeader`) — в PASS-прогоне R4.6 без правок.
15. **Параллельные правки и хуки** (§4.15) — G-14, G-15; R4.3 гоняет все `test_automation_*.py` и весь `apps/tasks/tests/` (G-10а); R4.4–R4.6 гоняют сторож UX `uxContract.test.ts` в своём PASS-прогоне (G-12а); новые тесты R4.3 импортируют новый код внутри тестов (R4.3 Step 2); запрос шаблонов в `AutomationPage` — только на разделе `templates` и в конструкторе с `?template=` (Interfaces R4.6).
16. **План (не спека): полосы, куски, снимки, данные К-2.** Данные стенда засеиваются **до** проверки путей, а `404` читается как «старый код» только после предпроверки компании (три `True` и метка хоста) и выданного токена; в заголовке `X-HTQ-Company` — метка хоста пилота (`group`), а не слаг: у компании с псевдонимом адрес по слагу — 404. Пробник К-2 выбирает участников проверкой права, пароля стенда `demo12345` (`check_password`) и входа в пилот (`user_may_enter_company`): главы A и B — разные люди с непересекающимися поддеревьями; владелец проекта с `hr:read`, видящий проект не через его доску, и период с отчётом задачи, которую он **не видит** (`visibility_q` исключена целиком, `assert not visible_ids`), а не просто «где он не участник»; наблюдатель задачи без объёмов с `can_progress = false`. Стенд перед К-2 перезапускается и отвечает 200 на новых путях. Ни один файл не правится обеими полосами. Коммит каждой задачи — ровно её список; общие файлы — из снимка, снятого после её зелёных проверок. R4.2 и R4.3 не меняют файлов R4.1 (`company_guard.py` только импортируют), R4.5 и R4.6 — файлов R4.4 (`sha256sum -c`). После коммитов волны `git diff HEAD` по общим файлам пуст. Ручка выгрузки зовёт `mspdi_export.*` атрибутами модуля (`test_view_uses_module_attributes`).

---

### Task R4.0: База и фаза R4 (контроллер)

**Lane:** контроллер. **Depends:** —. Спека, таблица Phase R4, строка R4.0.

- [ ] **Step 1: tsc.** `cd /c/Users/User/Desktop/HTQ-Web/frontend && mkdir -p ../.superpowers/r4-snap/R4.0 && npx tsc --noEmit -p tsconfig.app.json > ../.superpowers/r4-snap/R4.0/tsc.txt 2>&1; grep -c "error TS" ../.superpowers/r4-snap/R4.0/tsc.txt` — ожидается 141; отдельно `grep -c "HRDailyReports" ../.superpowers/r4-snap/R4.0/tsc.txt` — ожидается 17. Полный вывод — база R4.4 (G-9).
- [ ] **Step 2: vitest.** `cd /c/Users/User/Desktop/HTQ-Web/frontend && npx vitest run` целиком — поимённый список падающих тестов. Отдельной строкой — падения `src/lib/ux/__tests__/uxContract.test.ts` (имя `it` и названные в сообщении файлы): это база сторожа UX для R4.4–R4.6 (G-12а).
- [ ] **Step 3: eslint.** `npx eslint . -c eslint.ci.config.js` — 0 ошибок.
- [ ] **Step 4: сборка.** `npm run build` — проходит, бюджет не превышен. Записать `totalJS` и `totalAssets` из отчёта `scripts/check-bundle-size.mjs`.
- [ ] **Step 5: Commit** (отдельный, первый в волне; полосы стартуют после него): `Plans.md` (фаза R4 уже внесена планировщиком; контроллер дописывает числа базы в строку R4.0), `docs/plans/2026-12-01-review-fixes-wave4-spec.md`, `docs/plans/2026-12-01-review-fixes-wave4-plan.md`.
  ```
  docs(plans): волна 4 доработок по ревью — спека, план, фаза R4

  База: tsc <N> ошибок (HRDailyReports.tsx — <M>); vitest — падают: <список или «нет»>;
  eslint 0; build ok, totalJS <X> КБ, totalAssets <Y> КБ.

  Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
  ```

---

### Task R4.1: Выгрузка таблицы задач в MS Project — бэкенд (п.9) `[tdd:required]`

**Lane:** A (первая задача полосы). **Depends:** R4.0. Спека §2.1, G-19, G-20.

**Files:**
- Create: `backend/apps/tasks/company_guard.py` — `no_company_response(request) -> JsonResponse | None`: `current_company_or_none() is None` → 403 `{"detail": "Доступно только на адресе компании", "code": "company_required"}`, иначе `None`. Образец — `apps/hr/views.py::_no_company_response` (`:4273-4290`), докстринг — почему первой строкой (на бою таблиц `tasks_*` в `public` нет).
- Create: `backend/apps/tasks/services/mspdi_export.py` — `EXPORT_LIMIT = 5000`, `today()`, `file_name()`, `_shift(d, n)`, `working_days(a, b)`, `nth_working_day(s, e)`, `collect(qs) -> ExportData`, `render(data, today) -> bytes`.
- Modify: `backend/apps/tasks/views.py`, `backend/apps/tasks/urls.py` — куски R4.1 из таблицы «Общие файлы внутри полосы».
- Create test: `backend/apps/tasks/tests/test_mspdi_export.py`.
- Run-only: `apps/tasks/tests/test_list_scope.py`, `apps/tasks/tests/test_module_gate.py`, `apps/access/tests/test_gate.py`, `apps/core/tests/test_app_isolation.py`.
- Снимок (последний шаг): `views.py`, `urls.py`; контрольные суммы — `company_guard.py`, `mspdi_export.py`, `test_mspdi_export.py`.

**Interfaces:**
- `views._task_filters(request) -> tuple[dict, str | None]` — словарь фильтров ровно как сегодня в `_list_tasks` (`:430-451`) и `tab` с проверкой `None|mine|department`; ошибка — `_ParamError` с прежним телом. `views._task_queryset(request, filters, tab)` = `task_service.filtered_tasks(scope=task_scope.for_request(request), extra_q=task_service.tab_q(tab, scope), **filters)`. `_list_tasks` разбирает `offset`/`limit` сам и **первым**, как сегодня (`:428-429`; при `offset=-1&assignee_id=abc` — прежняя ошибка `offset`), затем `_task_filters`. Страницу строит **прежний** `task_service.list_tasks(offset=offset, limit=limit, scope=scope, extra_q=task_service.tab_q(tab, scope), **filters)` (`task_service.py:288-296`) — с теми же аргументами выборки, что `_task_queryset`: `list_tasks` — это `filtered_tasks(...)` плюс `select_related(...)`, `prefetch_related(...)` и `order_by("-created_at")`, поэтому выборка у списка и у выгрузки одна (G-19), а порядок и предвыборка списка не меняются. **Резать срез `_task_queryset(...)[offset:offset + limit]` в списке нельзя**: пропали бы порядок `-created_at` и предвыборка (N+1 в `task_response.build_list`). Ответ прежний.
- Ручка `export_tasks_mspdi` — `api_view(methods=("GET",), module="tasks", level="admin")`, без `body=`. Порядок: `company_guard.no_company_response(request)` → `_task_filters` (422 как у списка; `offset`/`limit` не читаются) → `qs = _task_queryset(...)` → `qs.order_by().count() > mspdi_export.EXPORT_LIMIT` → 422 `{"detail": f"В отборе больше {mspdi_export.EXPORT_LIMIT} задач — сузьте отбор"}` → `mspdi_export.render(mspdi_export.collect(qs), mspdi_export.today())` → 200 `application/xml; charset=utf-8`, `Content-Disposition` — `django.utils.http.content_disposition_header(True, mspdi_export.file_name())` (как `apps/bpp/services/core/export.py:253`).
- **Импорт — модулем, обращения — атрибутом модуля в момент запроса.** В `views.py` — `from .services import mspdi_export` (или `from apps.tasks.services import mspdi_export`) и `from . import company_guard`; **нельзя** `from .services.mspdi_export import render, collect, today, EXPORT_LIMIT`. Все пять имён (`EXPORT_LIMIT`, `today`, `file_name`, `collect`, `render`) зовутся как `mspdi_export.<имя>` внутри тела ручки: иначе `monkeypatch.setattr(mspdi_export, …)` в `test_export_limit_counts_with_tab` (предел и шпион на `render`) и автоиспользуемая подмена `today` не сработают, а тест пройдёт или упадёт не по той причине. Сторож — `test_view_uses_module_attributes`: `inspect.getsource(views.export_tasks_mspdi)` содержит `mspdi_export.render(`, `mspdi_export.collect(`, `mspdi_export.today(`, `mspdi_export.EXPORT_LIMIT`, а в `views.__dict__` нет имён `render`, `collect`, `EXPORT_LIMIT` из модуля выгрузки (`getattr(views, n, None) is not getattr(mspdi_export, n)` для каждого).
- `ExportData` (dataclass): `tasks: list[TaskRow]` (`id`, `key`, `summary`, `status`, `progress_percent`, `parent_id`, `start_date`, `due_date`, `estimated_working_days`, `user_ids: tuple[int, ...]`), `links: list[tuple[int, int, str]]`, `names: dict[int, str]`, `calendar: list[dict] | None` (строки `production_days` окна или `None` при пустом окне).
- `collect(qs)` — запросы: задачи с `prefetch_related("assignees")` и `.only(...)` нужных полей; одна выборка `TaskLink` (`Q(source_id__in=ids) | Q(target_id__in=ids)`); одна волна `hydration.user_briefs`; окно `W` по спеке §2.1 п.5 и не больше одного `refdata.production_days(W.lo, W.hi)`. Других запросов нет (AC-21).
- `render(data, today)` — без БД и `refdata`; теги без пространства имён, `root.set("xmlns", "http://schemas.microsoft.com/project")`, `ET.tostring(root, encoding="utf-8", xml_declaration=True)`. Обходы — явным стеком (кольца родителей, лес, `OutlineNumber`, `tin`/`tout`, Тарьян или Косарайю). Таблица порядка — спека §2.1 п.4а. Модуль XML только **собирает**, чужого XML не разбирает, поэтому `defusedxml` не нужен (G-8: зависимостей нет); `ET.fromstring` — только в тестах, над собственным выводом.

- [ ] **Step 1:** `docker info` проходит; `docker compose -f docker-compose.test-local.yml up -d db`.
- [ ] **Step 2: Тесты `test_mspdi_export.py`.** Автоиспользуемая фикстура файла — `monkeypatch.setattr(mspdi_export, "today", lambda: date(2026, 12, 1))`. Помощники файла: `_xml(resp)` — `ET.fromstring(resp.content)`, `NS = "{http://schemas.microsoft.com/project}"`; `_tasks(root)` — список `Task` по порядку; `_count(monkeypatch, name)` — обёртка-счётчик над `apps.refdata.interface.<name>`. Задачи — `org_fixtures.make_task(...)` / `Task.objects.create` в схеме теста; «записано мимо сервиса» — `Task.objects.filter(pk=…).update(...)` и `TaskLink.objects.create(...)`. Люди для AC-25 и AC-33 — `User.objects.create(pk=<id>, …)` первыми строками теста (явный `pk` не трогает последовательность; тест не заводит после них учёток с автоинкрементом).
  - `test_export_headers_and_raw_bytes` и `test_raw_bytes_single_default_namespace` — заголовки, имя `tasks-2026-12-01.xml`, корень, `SaveVersion` 14; байты начинаются с `<?xml`, `<Project xmlns="http://schemas.microsoft.com/project">` ровно раз, нет `ns0:` и `xmlns:`, `xmlns=` ровно раз (AC-1);
  - `test_export_requires_tasks_admin` — `employee-basic` → 403, без JWT → 401 (AC-2);
  - `test_filters_match_list` — параметризован по `status`, `project_id`, `standalone`, `department_id`, `assignee_id`, `search`, `scope=mine`, `scope=department`. Набор из 30 задач, `make_org()`, `assign(COMPANY, HEAD_IT, "tasks", "full")`, `as_user(HEAD_IT)`. Множество `UID` файла == множество `id` из `GET tasks/?<параметр>&limit=200` (AC-3);
  - `test_bad_params_same_422` — `assignee_id=abc` и `scope=x`: статус и тело выгрузки равны ответу списка (AC-3);
  - `test_visibility_matches_list` — задача `it` есть, задача `ops` нет у HEAD_IT ни в списке, ни в файле; у `admin_token()` есть обе; удалённая задача `it` — нет ни у кого (AC-4);
  - `test_no_pagination_offset_limit_ignored` — 60 задач → 60 `Task`; `?limit=10&offset=5`, `?limit=abc`, `?offset=-1` → 200 и те же 60 (AC-5);
  - `test_export_limit_counts_with_tab` — `monkeypatch.setattr(mspdi_export, "EXPORT_LIMIT", 3)` и шпион на `mspdi_export.render`: 4 задачи → 422, шпион не вызван; 3 → 200; 5 видимых, 3 из них в `scope=mine` → `scope=mine` 200 с 3 `Task`, без `scope` → 422 (AC-6);
  - `test_view_uses_module_attributes` — сторож импорта модулем (Interfaces): исходник ручки зовёт `mspdi_export.render(`, `mspdi_export.collect(`, `mspdi_export.today(`, `mspdi_export.EXPORT_LIMIT`; у модуля `views` нет своих ссылок на `render`, `collect`, `today`, `EXPORT_LIMIT` модуля выгрузки (к AC-6, AC-1);
  - `test_export_limit_message` — `assert mspdi_export.EXPORT_LIMIT == 5000`; текст 422 собирается из константы (`f"В отборе больше {EXPORT_LIMIT} задач — сузьте отбор"`), поэтому при подмене на 3 и 4 задачах `detail == "В отборе больше 3 задач — сузьте отбор"`. Вместе это и есть текст при настоящем пределе; 5001 задачу тест не заводит (AC-6);
  - `test_task_dates` — параметризован (а)…(е) спеки AC-7;
  - `test_non_working_days` — суббота, праздник 16.12.2026, окончание по оценке через праздник, ручная рабочая суббота 19.12.2026 (AC-8);
  - `test_estimate_out_of_range` — 4000, 0, отрицательная (AC-9);
  - `test_duration_matches_file_calendar` — свой подсчёт рабочих дней по `WeekDays` + `Exceptions` файла == `Duration / 8 ч` с `max(1, …)` на наборе AC-7, AC-8 и задачи 2040 г. (AC-10);
  - `test_calendar_exceptions` — окно 01.12.2026–31.03.2027: нерабочие исключения 16.12.2026, 01.01.2027, 08.03.2027, будних без праздника среди них нет; ручная рабочая суббота — рабочее исключение с интервалами 08–12, 13–17; окончание за краем дат — 01.04.2027 нерабочее исключение и `Finish` `2027-04-05T17:00:00` (AC-11);
  - `test_production_days_called_once_with_window` и `test_empty_window_skips_calendar` — один вызов с (`2026-12-01`, `2026-12-04`); `working_days_between`/`add_working_days` — ноль; без дат — ни вызова, ни `Exceptions`; задачи 2040 г. — ни вызова, ни `Exceptions`, `PT56H0M0S` (AC-12);
  - `test_percent_complete_and_active` (AC-13);
  - `test_name_trim_escape_and_control_chars` (AC-14);
  - `test_outline_hierarchy` (AC-15), `test_parent_outside_selection` (AC-16), `test_parent_loops` (AC-17), `test_row_order` (AC-18);
  - `test_blocks_with_mirror_one_link` — через `link_service.create_link` (AC-19); `test_lonely_is_blocked_by` (AC-20);
  - `test_query_count_constant` — `CaptureQueriesContext` после прогрева; 5 и 40 задач с родителями, связями, исполнителями, датами — одинаковое число (AC-21);
  - `test_relates_duplicates_and_outside_links_skipped` (AC-22);
  - `test_no_links_between_ancestor_and_descendant` (AC-23);
  - `test_cycles_keep_forward_edges_only` — все случаи AC-24, включая обратный порядок вставки `TaskLink`; в каждом — проверка ацикличности графа `PredecessorLink` файла (помощник `_acyclic(root)`, Кан по рёбрам файла) (AC-24);
  - `test_resources_and_assignments` (AC-25);
  - `test_refdata_disabled` — `ServiceStatus.objects.update_or_create(app_label="refdata", defaults={"enabled": False})` (как `test_hydration.py:135-139`): с датой в окне → 503 `{"code": "service_disabled", "service": "refdata"}`; без дат → 200; только 2040 г. → 200 (AC-26);
  - `test_no_company_403_before_sql` — `Client().get(..., HTTP_AUTHORIZATION=f"Bearer {token(is_superuser=True)}")` без `X-HTQ-Company`: 403 `company_required`, в `CaptureQueriesContext` нет `"tasks_`; с `assignee_id=abc` — тоже 403 (AC-27);
  - `test_route_resolves_to_export` — `resolve("/api/tasks/v1/tasks/export.mspdi.xml").func` — ручка выгрузки (AC-28);
  - `test_list_default_page_unchanged` — `GET tasks/` без параметров на 60 задачах — 50 строк, `limit=201` → 422 (AC-29; `test_list_scope.py` — run без правок);
  - `test_list_order_and_queries_unchanged` — к AC-29 (сторож G-19 сверх `test_list_scope.py`, который порядок не проверяет): 5 задач с `created_at`, выставленным `Task.objects.filter(pk=…).update(created_at=…)` вразнобой с `pk`, — `id` ответа `GET tasks/` идут по убыванию `created_at`; `offset=-1&assignee_id=abc` → 422 с телом про `offset`, как до правки (тело записать литералом с нетронутого `views.py` до Step 4); число SQL у `GET tasks/` после прогрева на 5 и на 25 задачах с исполнителями, метками и подзадачами — одинаковое;
  - `test_element_order_matches_schema_table` — копия таблицы §2.1 п.4а словарём; проверки AC-30 целиком, в т.ч. пустые `Resources`/`Assignments` у выборки без исполнителей (AC-30);
  - `test_render_5000_tasks_under_10s` и `test_render_deep_chain_without_recursion` — на `render` без БД: цепочка глубиной 5000; отдельно 5000 корней (2500 вековых отрезков, 2500 с оценкой 3650), 20 000 связей со случайными циклами (`random.Random(20261201)`), календарь окна — синтетические строки; `time.perf_counter()` < 10 с, нет `RecursionError`, граф ацикличен (AC-31);
  - `test_working_day_helpers_match_naive` — 500 пар (сид фиксирован; внутри окна, через границы, снаружи): `working_days`/`nth_working_day` == наивный подсчёт по `is_working` (AC-31);
  - `test_date_edges_no_overflow` — три выборки по одной задаче и одна общая (AC-32);
  - `test_namesakes_order_deterministic` — тёзки 7 и 5; две выгрузки побайтно равны (AC-33).
- [ ] **Step 3: FAIL.** `cd /c/Users/User/Desktop/HTQ-Web/backend && ../.venv/Scripts/python.exe -m pytest apps/tasks/tests/test_mspdi_export.py -q` — падают (ручки и модуля нет).
- [ ] **Step 4: Реализация.** Сначала `company_guard.py`, затем `_task_filters`/`_task_queryset` и перевод `_list_tasks` на них — сразу прогон `apps/tasks/tests/test_list_scope.py` без правок (G-19). Затем `mspdi_export.py` (сначала `_shift`, `working_days`, `nth_working_day` под `test_working_day_helpers_match_naive`, потом `render`, потом `collect`), ручка и путь.
- [ ] **Step 5: PASS.** Команда Step 3 — зелёная. Затем отдельным запуском: `cd /c/Users/User/Desktop/HTQ-Web/backend && ../.venv/Scripts/python.exe -m pytest apps/tasks/tests/test_list_scope.py apps/tasks/tests/test_module_gate.py apps/access/tests/test_gate.py apps/core/tests/test_app_isolation.py -q` — зелёные без правок.
- [ ] **Step 6: Снимок** `views.py`, `urls.py` в `.superpowers/r4-snap/R4.1/` (G-«Снимки»), затем контрольные суммы:
  ```bash
  cd /c/Users/User/Desktop/HTQ-Web && sha256sum backend/apps/tasks/company_guard.py backend/apps/tasks/services/mspdi_export.py backend/apps/tasks/tests/test_mspdi_export.py > .superpowers/r4-snap/R4.1/exclusive.sha256
  ```
- [ ] **Step 7: Commit** (контроллер, в К-1, первым; `company_guard.py`, `mspdi_export.py`, `test_mspdi_export.py` — из дерева, перед этим `cd /c/Users/User/Desktop/HTQ-Web && sha256sum -c .superpowers/r4-snap/R4.1/exclusive.sha256` — все `OK`; `views.py`, `urls.py` — из снимка R4.1; + `Plans.md` с `cc:完了` у R4.1 без хеша; исправления после снимка — по И-1/И-3):
  ```
  feat(tasks): выгрузка таблицы задач в MS Project (MSPDI)

  GET tasks/export.mspdi.xml — та же выборка, что у списка (_task_filters,
  _task_queryset), без постраничности, предел 5000; ручное планирование,
  календарь одним production_days, связи без циклов и без связей
  предок–потомок; company_guard для новых ручек волны.

  Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
  ```

---

### Task R4.2: Выработка проекта за день или период — бэкенд (п.13) `[tdd:required]`

**Lane:** A. **Depends:** R4.1 (правка `views.py`/`urls.py` — после снимка R4.1; `company_guard` — импорт). Спека §2.2, G-20.

**Files:**
- Modify: `backend/apps/tasks/services/daily_report_service.py` — у `list_reports` (`:57-72`) необязательный `project_id`: фильтр `task__project_id=project_id, task__is_deleted=False` и `select_related("task__site", "task__site_block")`; прежние вызовы без `project_id` не меняются (AC-13).
- Modify: `backend/apps/tasks/schemas.py` (кусок R4.2), `backend/apps/tasks/views.py`, `backend/apps/tasks/urls.py` (куски R4.2).
- Create test: `backend/apps/tasks/tests/test_project_daily_reports_api.py`.
- Run-only: `apps/tasks/tests/test_daily_reports_api.py`, `apps/tasks/tests/test_project_staff_reports_api.py`, `apps/access/tests/test_gate.py`.
- Снимок (последний шаг): `schemas.py`; контрольные суммы — `daily_report_service.py`, `test_project_daily_reports_api.py`, `views.py`, `urls.py`.

**Interfaces:**
- `schemas.ProjectDailyReportRow(DailyReportResponse)` с `comment: str | None` и полями `task_summary: str`, `task_visible: bool`, `site_id`, `site_name`, `site_block_id`, `site_block_name` (`int | None`/`str | None`).
- **Откуда берутся добавочные поля.** `build_reports` (`daily_report_service.py:273-292`) их не отдаёт и **не меняется** (AC-13). Поля дописывает вью (или её локальный помощник `_project_report_row(report, base: dict) -> dict` в `views.py`) после `build_reports`, из уже загруженного `report.task` — без новых запросов, связи подтянуты `select_related("task__site", "task__site_block")` в `list_reports(project_id=…)`: `task_summary = report.task.summary`, `site_id = report.task.site_id`, `site_name = report.task.site.name if report.task.site_id else None`, `site_block_id = report.task.site_block_id`, `site_block_name = report.task.site_block.name if report.task.site_block_id else None`. Пара «отчёт ↔ словарь» — по `id` (словарь `build_reports` несёт `id` отчёта); порядок `build_reports` не меняется. `test_query_count_constant` в Step 1 ловит запрос на строку, если связь забыта в `select_related`.
- Ручка `project_daily_reports(request, project_id)` — `api_view(methods=("GET",), module="tasks", level="read")`, без `body=`. Порядок: `company_guard.no_company_response(request)` → `_staff_project(request, project_id)` (чтение; 404/403 как у численности) → `date_from`/`date_to` через `_date_param` (нет обоих — `timezone.localdate()`, один — второй равен ему, `date_from > date_to` → 422; **длина считается включительно** (уточнение У-2): `(date_to - date_from).days + 1 > 93` → 422 `{"detail": "Период — не больше 93 дней"}`; один день — длина 1) → `list_reports(project_id=…, date_from=…, date_to=…)` → `build_reports` → строки `ProjectDailyReportRow`; `task_service.visible_ids(ids задач строк, scope)` **одним вызовом**, у строк невидимых задач `task_visible=False` и `comment=None` — в вью, после `visible_ids`, не в `build_reports`. Порядок `-work_date, -id`.
- Пути: `projects/<int:project_id>/daily-reports` и `…/daily-reports/`.

- [ ] **Step 1: Тесты `test_project_daily_reports_api.py`.** Фикстуры по образцу `test_project_staff_reports_api.py` (`site`, `block`, `project`; `hydration.employee_department_id` — `monkeypatch`) и `org_fixtures` (`make_org`, держатель `project.board` — как `org_fixtures.py:100-102`). Проект с владельцем; T1 — владелец её исполнитель; T2, T3 — задачи чужого отдела, владелец в них не участник; отчёты с комментариями «к1», «к2», «к3». Предусловие в каждом тесте прав: тот же пользователь получает тот же статус на `GET projects/<id>/staff-board` (круг смотрящих — как у численности).
  - `test_owner_sees_all_project_reports_today` — T1, T2, T3 за сегодня, вчерашнего нет (AC-1);
  - `test_period_bounds_and_order` — 25.11–30.11 включительно, `-work_date, -id` (AC-2);
  - `test_single_bound_is_one_day` (AC-3);
  - `test_period_validation` — перевёрнутый → 422; `date_from=2026-09-01&date_to=2026-12-03` (94 дня включительно) → 422 с текстом; `date_from=2026-09-01&date_to=2026-12-02` (93 дня) → 200; `2026-12-01…2026-12-01` → 200 (те же пары — в R4.5 Step 5, У-2); `date_from=abc` → 422, тело равно ответу `roadmaps/<id>/daily-reports?date_from=abc` (AC-4);
  - `test_access_matrix` — администратор (`admin_token`) 200; держатель «Доски задач проекта» 200; рядовой, видящий проект, не владелец — 403; проект вне видимости — 404 (AC-5);
  - `test_other_project_excluded` (AC-6);
  - `test_deleted_report_and_task_excluded` — и у администратора (AC-7);
  - `test_task_visible_flags` — у владельца `true` у T1 и `false` у T2, T3 (строки на месте); у держателя доски и администратора — `true` у всех (AC-8);
  - `test_row_fields` — набор полей AC-9; задача без объекта и блока → оба `null`;
  - `test_query_count_constant` — 3 и 30 отчётов разных задач и блоков, у владельца (с `visible_ids`), после прогрева — равное число SQL (AC-10);
  - `test_auth_and_gate` — без JWT 401, роль без модуля `tasks` → 403 гейта (AC-11);
  - `test_no_company_403_before_sql` — суперпользователь без заголовка компании, в т.ч. с `date_from=abc` → 403 `company_required`, нет SQL с `"tasks_` (AC-12);
  - `test_comment_hidden_for_invisible_tasks` — у владельца «к1» и `null` у T2, T3 (`quantity`, `headcount`, `author_name` на месте), подстрок «к2», «к3» в `resp.content` нет; у держателя доски и администратора — все три текста (AC-14).
- [ ] **Step 2: FAIL.** `cd /c/Users/User/Desktop/HTQ-Web/backend && ../.venv/Scripts/python.exe -m pytest apps/tasks/tests/test_project_daily_reports_api.py -q`.
- [ ] **Step 3: Реализация** по Interfaces.
- [ ] **Step 4: PASS.** Команда Step 2 — зелёная. Затем отдельным запуском: `cd /c/Users/User/Desktop/HTQ-Web/backend && ../.venv/Scripts/python.exe -m pytest apps/tasks/tests/test_daily_reports_api.py apps/tasks/tests/test_project_staff_reports_api.py apps/access/tests/test_gate.py apps/tasks/tests/test_mspdi_export.py -q` — зелёные без правок (AC-13; `test_mspdi_export.py` — что правка `views.py` не задела R4.1). `cd /c/Users/User/Desktop/HTQ-Web && sha256sum -c .superpowers/r4-snap/R4.1/exclusive.sha256` — все `OK`.
- [ ] **Step 5: Снимок** `schemas.py` в `.superpowers/r4-snap/R4.2/`, затем контрольные суммы:
  ```bash
  cd /c/Users/User/Desktop/HTQ-Web && sha256sum backend/apps/tasks/services/daily_report_service.py backend/apps/tasks/tests/test_project_daily_reports_api.py backend/apps/tasks/views.py backend/apps/tasks/urls.py > .superpowers/r4-snap/R4.2/exclusive.sha256
  ```
- [ ] **Step 6: Commit** (контроллер, в К-1, после R4.1; `daily_report_service.py`, `test_project_daily_reports_api.py`, `views.py`, `urls.py` — из дерева (R4.2 — последняя в цепочке `views.py`/`urls.py`); `schemas.py` — из снимка R4.2; перед этим `cd /c/Users/User/Desktop/HTQ-Web && sha256sum -c .superpowers/r4-snap/R4.2/exclusive.sha256`; + `Plans.md` с `cc:完了` у R4.2 без хеша):
  ```
  feat(tasks): выработка проекта за день или период — projects/<id>/daily-reports

  Права — как у численности (_staff_project); все отчёты задач проекта,
  task_visible по visibility_q, comment: null у невидимых задач; не больше
  93 дней.

  Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
  ```

---

### Task R4.3: Шаблоны автоматизации по ссылке — бэкенд (п.12) `[tdd:required]`

**Lane:** A. **Depends:** R4.2 (правка `schemas.py` — после снимка R4.2). Спека §2.3, G-16…G-18, G-20.

**Files:**
- Modify: `backend/apps/tasks/models.py` — `AutomationTemplate` (спека §2.3 п.1; поля компании нет), `UniqueConstraint(fields=["share_token_hash"], condition=Q(share_token_hash__isnull=False), name="uq_tasks_automation_template_share")`, индекс по `owner_id`.
- Create: `backend/apps/tasks/migrations/0039_automation_template.py` — `cd /c/Users/User/Desktop/HTQ-Web/backend && DJANGO_SETTINGS_MODULE=htqweb.settings.test ../.venv/Scripts/python.exe manage.py makemigrations tasks --name automation_template`, только `CreateModel` (ограничения — внутри неё).
- Modify: `backend/apps/tasks/services/automation/catalog.py`:
  - `TRIGGER_TYPES: dict[AutomationKind, type]`; `TRIGGERS_BY_KIND` (`:226-232`) строится из него;
  - `REF_PLACES` — 25 строк таблицы спеки §2.3 п.7 (роль, типы, параметр, вид, список, `use`, `when`, `shown`, `resets`, у `option` — параметр поля);
  - `_param(step, name)`; `_collect` (`:790-835`) переведён на `REF_PLACES` без изменения результата;
  - `parse_steps(kind, payload) -> tuple[trigger, conditions, actions]` (модели текущего каталога; ошибка — `DomainError("automation_template_outdated", …, status=422)`);
  - `strip_foreign(board, kind, payload) -> (trigger, conditions, actions, removed)`.
- Create: `backend/apps/tasks/services/automation/templates.py` — `from_rule`, `list_own`, `delete_own`, `share`, `unshare`, `shared`, `copy_shared`, `draft`; лимит `TEMPLATE_LIMIT = 100` под `pg_advisory_xact_lock(hashtext('tasks.automation_templates:<owner_id>'))`.
- Modify: `backend/apps/tasks/schemas.py` (кусок R4.3), `backend/apps/tasks/views_automation.py`, `backend/apps/tasks/urls_automation.py` — ручки спеки §2.3 п.2, оба написания пути.
- Modify: `backend/htqweb/logmask.py` — в `_SECRET_PATH` (`:26`) префиксы `/automation-templates/shared/` и `/tasks/automation/shared/`.
- Modify: `infra/nginx/default.conf` — абзац комментария над `map` (`:50-59`), две строки `map` до `default` (`:60-67`), `location ^~ /api/tasks/v1/automation-templates/shared/` (копия `/api/hr/v1/shared-files/`, `:339-354`, с `limit_req_status 429;`) и `location ^~ /tasks/automation/shared/` (как `/s/f/`, `:272-283`). Дословно — спека §2.3 п.9.
- Create tests: `backend/apps/tasks/tests/test_automation_templates.py`, `backend/apps/tasks/tests/test_automation_ref_places.py`, `backend/apps/tasks/tests/test_automation_template_nginx.py`. Modify test: `backend/htqweb/tests/test_logmask.py` (дописать, прежние проверки не трогать).
- Run-only: все `apps/tasks/tests/test_automation_*.py`, `apps/hr/tests/test_file_share_nginx.py`, `apps/companies/tests/test_models.py`, `apps/access/tests/test_gate.py`, `apps/core/tests/test_app_isolation.py`; затем широкий прогон (G-10а).
- Снимков нет: R4.3 — последняя в цепочке `schemas.py`, остальные файлы только её.

**Interfaces:**
- Ручки (`api_view(module="tasks", level=…)`, без `body=`, первая строка — `company_guard.no_company_response(request)`):
  - `POST boards/automation/<rule_id>/to-template` (`write`) → 201;
  - `GET automation-templates` (`read`);
  - `DELETE automation-templates/<id>` (`write`) → 204;
  - `POST|DELETE automation-templates/<id>/share` (`write`) → 200 `{"path"}` / 204;
  - `GET automation-templates/shared/<token>` (`read`);
  - `POST automation-templates/shared/<token>/copy` (`write`) → 201;
  - `GET automation-templates/<id>/draft?board=` (`read`), порядок проверок — спека §2.3 п.2, шаги 1–8.

  Для путей с двумя методами — строгий диспетчер по `request.method` на гейтированные функции (сторож `test_gate.py`).
- `to-template`: любой `Http404` из `board_service.resolve` и отсутствие правила → **один** ответ `rules._rule`-тела `{"detail": "Automation not found"}`; `ServiceDisabled` не ловится. `ref_names` — по `_collect` над разобранными моделями, `references()` не зовётся.
- Вывод шаблона — спека §2.3 п.3 (без `share_token_hash`); общий — `{name, kind, icon, trigger, conditions, actions, ref_names, owner_name, is_own}` (сырые шаги, `payload` не разбирается); черновик — `{kind, name, icon, trigger, conditions, actions, enabled: true, removed}`, `removed` — `[{path, ref, id, required}]` только по видимым (`shown`) местам.

- [ ] **Step 1: Слепок `_collect` до правки** (AC-26). Сначала пишется `test_collect_unchanged_snapshot` в `test_automation_templates.py`: набор автоматизаций на каждую строку `REF_PLACES` вида `label|user|field|template`, в состояниях «`when` истинно» и «`when` ложно» (`set_due` с `mode="in_days"` и `field_id`, `sort_column` с `by="due"` и `field_id`, `assigned` с `who="anyone"` и `user_id`, `add_checklist` с `template_id=""`). Слепок `_Refs` — `labels`, `users`, `templates` и `fields` как `{field_id: [(use, spec.model_dump(mode="json")), …]}` в порядке добавления — **литералами в тесте**; рядом — результат `catalog.validate` на доске A (`code`, `detail`, `details` или «ок»). Прогон на нетронутом `catalog.py` — **зелёный**: `cd /c/Users/User/Desktop/HTQ-Web/backend && ../.venv/Scripts/python.exe -m pytest apps/tasks/tests/test_automation_templates.py -k collect_unchanged -q`. Не сходится — прав код: литерал правится по факту до правки, а не после.
- [ ] **Step 2: Тесты `test_automation_templates.py`** (доски — отдел A и отдел B одной компании, глава каждого — администратор своей доски; поля, варианты, шаблоны чек-листов и метки — на доске A; помощники `automation_helpers.dept_board`, `add_rule`, `label`, `members`).
  **Импорты нового кода — только внутри тестов.** На уровне модуля файл импортирует лишь то, что есть до правки (`catalog`, `models` без новых имён, помощники, `Client`). `from apps.tasks.services.automation import templates`, `from apps.tasks.models import AutomationTemplate`, `catalog.REF_PLACES`/`catalog.strip_foreign`/`catalog.parse_steps` — в теле теста или в фикстуре (`templates = importlib.import_module("apps.tasks.services.automation.templates")`). Иначе в Step 5 сборка всего файла упала бы на `ImportError`, и слепок `test_collect_unchanged_snapshot` не запустился бы вовсе. Новые ручки тесты зовут по адресу (`Client`), а не импортом вьюх. В `test_automation_ref_places.py` это правило не нужно: файл целиком новый и до Step 6 целиком красный.
  - `test_to_template_copies_rule_and_ref_names` (AC-1), `test_to_template_by_viewer_and_invisible_404` (AC-2), `test_to_template_name_rules` (AC-3), `test_template_survives_rule_delete` (AC-4);
  - `test_list_own_newest_first` (AC-5), `test_delete_own_and_foreign` (AC-6);
  - `test_share_stores_only_hash` (AC-7), `test_shared_open_by_member` (AC-8), `test_share_again_revokes_old` (AC-9), `test_unshare_idempotent` (AC-10), `test_unknown_revoked_reissued_same_404` (AC-11);
  - `test_shared_other_company_404` — фикстура `two_company_schemas`, шаблон и ссылка — сервисом `templates.py` внутри `use_company(x)`; `assign(x, uid, "tasks", "full")`, `assign(y, uid, "tasks", "full")`; `company=y` на адресе `y` → 404 тем же телом; контроль `company=x` на `x` → 200 (AC-12);
  - `test_copy_shared_independent` (AC-13);
  - `test_limit_100` и `test_limit_race_two_threads` (`transaction=True`, 99 шаблонов, два потока — ровно один 201) (AC-14);
  - `test_draft_same_board_nothing_removed` (AC-15), `test_draft_other_board_strips_refs` (AC-16), `test_draft_deleted_label` (AC-17), `test_draft_null_is_legal_any` (AC-18), `test_draft_options` (AC-19), `test_draft_writes_nothing` (AC-20);
  - `test_draft_check_order` — параметризован по случаям (а)…(е) AC-21;
  - `test_saving_draft_through_catalog` (AC-22), `test_draft_due_and_sort_by_field` (AC-23), `test_draft_create_task_mixed_lists` (AC-24);
  - `test_no_company_403_on_every_handle` — каждая ручка шаблонов, в т.ч. `to-template` с кривым телом и `GET shared/<token>`; нет SQL с `"tasks_` (AC-25);
  - `test_collect_unchanged_snapshot` (AC-26, Step 1);
  - `test_migration_0039_only_create_model` — `call_command("makemigrations", "tasks", "--check", "--dry-run")` без `SystemExit`; операции `0039` — только `CreateModel` (AC-28);
  - `test_hash_never_returned` — ни ключа `share_token_hash`, ни подстроки хеша ни в одном ответе (AC-29);
  - `test_copy_rule_handle_unchanged` (AC-34, вместе с `test_automation_api.py` без правок);
  - `test_template_handles_auth_and_gate` (AC-35), `test_shared_without_source_board_access` (AC-36), `test_ref_names_options_order` (AC-37), `test_strip_non_list_value_kept` (AC-38);
  - `test_outdated_template` (AC-39), `test_outdated_rule_to_template` (AC-40);
  - `test_hidden_places_rule_template` и `test_hidden_places_board_button_template` — с контролем причины `details == {"user_ids": [g1, g2, g3]}` и видимыми вариантами тех же шагов (AC-41);
  - `test_draft_normalized_defaults` (AC-42), `test_to_template_single_404_body` (AC-43).
- [ ] **Step 3: Тесты `test_automation_ref_places.py`** (AC-27):
  - `test_trigger_types_cover_every_kind` — `set(TRIGGER_TYPES) == set(AutomationKind)` и равенство JSON-схем `TRIGGERS_BY_KIND[k]` и `TypeAdapter(TRIGGER_TYPES[k])`;
  - `test_every_ref_field_has_a_place` — обход моделей (корни — `TRIGGER_TYPES`, члены `Condition` и `Action`; разворот `Optional`/`list`/`Annotated`/`Union`; вложенные `BaseModel`): у поля с видом `PARAM_KINDS` из `label|labels|field|person|people|template` — строка `REF_PLACES`, у `value` рядом с `field_id` — строка `option`, ссылка во вложенной модели — падение с текстом про вложенные пути; сообщение называет роль, тип и параметр;
  - `test_guard_catches_new_kind_label_id`, `test_guard_catches_condition_user_ids`, `test_guard_catches_nested_user_id` — три подмены корней обхода через `monkeypatch`;
  - `test_strip_foreign_clears_every_place` — по строке `REF_PLACES` шаг с чужой ссылкой (`9_000_000 + n` или `"zz<n>"`) при истинном и (где бывает) ложном `shown`; после `strip_foreign` на доске B глубокий обход JSON не находит значения, строка `removed` — только при истинном `shown`.
- [ ] **Step 4: Маскировка — тесты.** В `htqweb/tests/test_logmask.py` дописать `test_mask_automation_template_paths` (четыре строки AC-30) и `test_django_request_record_masked_for_templates` (`caplog`, AC-30). Новый `test_automation_template_nginx.py` по образцу `apps/hr/tests/test_file_share_nginx.py` (помощник `_block`, `skipif` без файла): `test_map_masks_template_paths` (AC-31), `test_template_locations` (AC-32: состав обоих блоков, нет `add_header`/`proxy_next_upstream` у API-блока, семь заголовков и нет `SAMEORIGIN` у страницы), `test_template_path_only_in_map_and_locations` (директивы без строк-комментариев; комментарий над `map` называет оба пути).
- [ ] **Step 5: FAIL.** `cd /c/Users/User/Desktop/HTQ-Web/backend && ../.venv/Scripts/python.exe -m pytest apps/tasks/tests/test_automation_templates.py apps/tasks/tests/test_automation_ref_places.py apps/tasks/tests/test_automation_template_nginx.py htqweb/tests/test_logmask.py -q` — новые падают **по отдельности** (каждый — своим `AssertionError`/`ImportError` внутри теста или 404 ручки), а не ошибкой сборки файла (`ERROR collecting` в выводе — значит, импорт нового кода стоит на уровне модуля, см. Step 2); `test_collect_unchanged_snapshot` и прежние проверки `test_logmask.py` — зелёные. `test_automation_ref_places.py` до Step 6 может падать и сборкой — он целиком новый.
- [ ] **Step 6: Таблица и `_collect`.** `TRIGGER_TYPES`, `REF_PLACES`, `_param`, перевод `_collect`. Сразу — `test_collect_unchanged_snapshot`, `apps/tasks/tests/test_automation_refs.py`, `apps/tasks/tests/test_automation_catalog.py` без правок — зелёные.
- [ ] **Step 7: Модель и миграция.** `AutomationTemplate`, затем `makemigrations tasks --name automation_template`; в `0039` только `CreateModel`.
- [ ] **Step 8: Сервис, вычистка, схемы, ручки, пути** по Interfaces.
- [ ] **Step 9: Маскировка** — `logmask.py`, `default.conf` по спеке §2.3 п.9.
- [ ] **Step 10: PASS.** Команда Step 5 — зелёная. Затем отдельными запусками:
  - `cd /c/Users/User/Desktop/HTQ-Web/backend && ../.venv/Scripts/python.exe -m pytest apps/tasks/tests/test_automation_*.py -q` (Git Bash раскрывает маску) — все `test_automation_*.py`, в т.ч. новые. Падение `test_automation_phrases_mirror.py` — см. оговорку в «Полосы исполнителей»;
  - `cd /c/Users/User/Desktop/HTQ-Web/backend && ../.venv/Scripts/python.exe -m pytest apps/hr/tests/test_file_share_nginx.py apps/companies/tests/test_models.py apps/access/tests/test_gate.py apps/core/tests/test_app_isolation.py -q` — зелёные без правок (AC-33);
  - `cd /c/Users/User/Desktop/HTQ-Web/backend && DJANGO_SETTINGS_MODULE=htqweb.settings.test ../.venv/Scripts/python.exe manage.py makemigrations --check --dry-run` — «No changes detected».
- [ ] **Step 11: Чужие файлы не тронуты.** `cd /c/Users/User/Desktop/HTQ-Web && sha256sum -c .superpowers/r4-snap/R4.1/exclusive.sha256 .superpowers/r4-snap/R4.2/exclusive.sha256` — все `OK` (в сумме R4.2 — и `views.py`, `urls.py`: R4.3 их не правит, ручки шаблонов — в `urls_automation.py`/`views_automation.py`).
- [ ] **Step 12: Широкий прогон** (G-10а): `wide.sh`, лог `wide-1.log`, итог `EXIT=0`. Номер лога и число тестов — в отчёте.
- [ ] **Step 13: Commit** (контроллер, в К-1, после R4.2; все файлы — из дерева, `schemas.py` — последний кусок; + `Plans.md` с `cc:完了` у R4.3 без хеша; исправления — по И-2/И-3):
  ```
  feat(tasks): шаблоны автоматизации по ссылке — AutomationTemplate и черновик для доски

  Миграция tasks/0039 (expand, на бою — migrate_companies). Черновик
  вычищает чужие ссылки по одной таблице REF_PLACES (по ней же _collect),
  removed с required; ссылка — токен с SHA-256, маскируется в map и своих
  location шлюза и в logmask.

  Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
  ```

---

### Task R4.4: Кнопка «Экспорт → MS Project» (п.9) `[tdd:required]`

**Lane:** B (голова цепочки B). **Depends:** R4.0 (старт — с начала волны, отступление 1). Коммит — в К-1 после коммита R4.3 (то есть после R4.1 с контрактом выгрузки). Спека §2.4.

**Files:**
- Modify: `frontend/src/api/tasks.ts` — `downloadTasksMspdi` (кусок R4.4).
- Modify: `frontend/src/pages/hr/HRTasks.tsx` — кнопка в шапке сразу после кнопки фильтров (`:208-216`).
- Modify: словари — `tasks.mspdiExport.{button,busy,hint,exportError,unavailable}`.
- Modify test: `frontend/src/pages/hr/__tests__/HRTasks.test.tsx` — **одна** правка прежнего кода (AC-6) и новые `it`.
- Create test: `frontend/src/api/__tests__/tasksExport.test.ts`.
- Run-only: `src/lib/i18n/__tests__/translationKeys.test.ts`, `src/lib/ux/__tests__/uxContract.test.ts` (G-12а), `src/features/tasks/board/__tests__/TasksTablePage.test.tsx`.
- Снимок (последний шаг): оба словаря, `api/tasks.ts`, `tsc.txt`; контрольные суммы — `HRTasks.tsx`, `HRTasks.test.tsx`, `tasksExport.test.ts`.

**Interfaces:**
- `downloadTasksMspdi(params: Record<string, string>, fileName: string): Promise<void>` — `api.get(\`${BASE}tasks/export.mspdi.xml${buildQuery(params, TASK_FIELD_ALIASES)}\`, { responseType: 'blob' })`, затем `saveBlob(res.data, fileName)`. Ошибка — три ветки спеки §2.4 п.1: (а) `response.data` — `Blob` с JSON → та же ошибка с разобранным `response.data`; (б) `response` есть, тело не `Blob`/не JSON → как есть; (в) `response` нет: `status === 503` → новый `Error` с `status: 503`, `isServerError: true` и текстом `i18next.t('tasks.mspdiExport.unavailable', …)`, иначе — как есть.
- `HRTasks`: имя файла `tasks-${format(new Date(), 'yyyy-MM-dd')}.xml` (местная дата браузера); параметры — тот же объект `params`, что уходит в `fetchTasks` (`:103-115`); `disabled` и «Выгрузка…» на время запроса; ошибка — `reportApiError(err, t('tasks.mspdiExport.exportError', 'Не удалось выгрузить задачи'))`.

- [ ] **Step 1: `tasksExport.test.ts`** (мок `@/api/client` и `@/lib/download`, как `api/__tests__/hrWizardApi.test.ts:8`; `sonner` замокан, `reportApiError` — настоящий):
  - `it('адрес с переименованными параметрами, responseType blob, saveBlob с именем')` (AC-4);
  - `it('422 и 403 из JSON-Blob → разобранный response.data.detail и тост')` (AC-3а);
  - `it('503 без response → текст выгрузки; 500 и сеть — тот же объект')` (AC-3б);
  - `it('HTML-Blob и пустое тело → тот же объект, разбор не бросает')` (AC-5).
- [ ] **Step 2: `HRTasks.test.tsx`.** Правка AC-6: `const downloadTasksMspdi = vi.hoisted(() => vi.fn())` рядом с `fetchTasks` (`:30`), ключ в объекте мока `@/api/tasks` (`:31-36`), `downloadTasksMspdi.mockResolvedValue(undefined)` в `beforeEach` (`:48-51`). Прежние `it` и `expect` — без изменений. Новые:
  - `it('«Экспорт → MS Project» шлёт объект последнего fetchTasks и имя tasks-2026-12-01.xml')` (AC-1);
  - `it('во время выгрузки кнопка недоступна, двойной клик — один вызов')` (AC-2);
  - `it('разобранная 422 → тост с текстом сервера, кнопка снова доступна')` (AC-3).
- [ ] **Step 3: FAIL.** `cd /c/Users/User/Desktop/HTQ-Web/frontend && npx vitest run src/api/__tests__/tasksExport.test.ts src/pages/hr/__tests__/HRTasks.test.tsx` — новые падают, прежние `it` `HRTasks.test.tsx` — зелёные.
- [ ] **Step 4: Реализация** по Interfaces.
- [ ] **Step 5: PASS.** `cd /c/Users/User/Desktop/HTQ-Web/frontend && npx vitest run src/api/__tests__/tasksExport.test.ts src/pages/hr/__tests__/HRTasks.test.tsx src/features/tasks/board/__tests__/TasksTablePage.test.tsx src/lib/i18n/__tests__/translationKeys.test.ts src/lib/ux/__tests__/uxContract.test.ts` — зелёные; у `uxContract.test.ts` падают только тесты из списка R4.0 (G-12а).
- [ ] **Step 6: tsc и eslint.**
  - полный tsc по G-9 в `.superpowers/r4-snap/R4.4/tsc.txt` — **не больше** `R4.0/tsc.txt`;
  - `cd /c/Users/User/Desktop/HTQ-Web/frontend && npx eslint -c eslint.ci.config.js src/api/tasks.ts src/pages/hr/HRTasks.tsx src/pages/hr/__tests__/HRTasks.test.tsx src/api/__tests__/tasksExport.test.ts` — 0 ошибок.
- [ ] **Step 7: Снимок** `frontend/public/locales/ru/translation.json`, `frontend/public/locales/en/translation.json`, `frontend/src/api/tasks.ts` в `.superpowers/r4-snap/R4.4/`; затем
  ```bash
  cd /c/Users/User/Desktop/HTQ-Web && sha256sum frontend/src/pages/hr/HRTasks.tsx frontend/src/pages/hr/__tests__/HRTasks.test.tsx frontend/src/api/__tests__/tasksExport.test.ts > .superpowers/r4-snap/R4.4/exclusive.sha256
  ```
- [ ] **Step 8: Commit** (контроллер, в К-1, после R4.3; словари и `api/tasks.ts` — из снимка R4.4, прочие — из дерева после `cd /c/Users/User/Desktop/HTQ-Web && sha256sum -c .superpowers/r4-snap/R4.4/exclusive.sha256`; статус `cc:WIP`):
  ```
  feat(tasks): кнопка «Экспорт → MS Project» в таблице задач

  Та же выборка, что у таблицы; текст сервера из JSON-Blob ошибки, у 503 —
  свой текст выгрузки.

  Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
  ```
- [ ] **Step 9 (контроллер, К-2):** спека §2.4 AC-7 — 1280 px, `admin`, `/tasks/list` с отбором; файл `tasks-<сегодня>.xml` разбирается (`python -c "import xml.etree.ElementTree as E; E.parse(r'<путь>')"`), число `Task` = число задач отбора (подсчёт — `GET /api/tasks/v1/tasks/?<тот же отбор>&limit=200` до 200 задач или `grep -c "<Task>"`). Открытие в MS Project — у владельца (спека §3 «Риски»). Прошла — `cc:完了 [<коммит>]`.

---

### Task R4.5: Ежедневный отчёт у сотрудника и выработка у проекта (п.13) `[tdd:required]`

**Lane:** B. **Depends:** R4.4 (старт — после снимка R4.4: словари и `api/tasks.ts` — правка поверх него). Коммит — в К-1 после коммита R4.4, то есть после R4.2 с контрактом выработки (отступление 1). Спека §2.5.

**Files:**
- Modify: `frontend/src/components/tasks/TaskDailyReporting.tsx` — необязательный проп `mayReport?: boolean` (заменяет `canReportOnTask`, `:215`); тексты без объёмов — спека §2.5 п.2.
- Modify: `frontend/src/components/tasks/DailyReportDialog.tsx` — необязательный `defaultWorkDate?: string` для нового отчёта (`emptyForm`, `:43-46`).
- Modify: `frontend/src/features/tasks/board/card/CardModal.tsx` — блок после «Описания» (`:353-360`), до чек-листов.
- Modify: `frontend/src/pages/hr/HRDailyReports.tsx` — починка по контракту и «+ Отчёт».
- Modify: `frontend/src/pages/hr/HRProjectStaffReports.tsx` — вкладки «Численность | Выработка» по `?tab=staff|output`.
- Modify: `frontend/src/api/tasks.ts` (кусок R4.5), `frontend/src/types/tasks.ts` — `ProjectDailyReportRow`.
- Modify: словари — ключи R4.5 из таблицы «Общие файлы».
- Tests: `frontend/src/components/tasks/__tests__/TaskDailyReporting.test.tsx` (новый), `frontend/src/features/tasks/board/card/__tests__/CardModalDailyReport.test.tsx` (новый), `frontend/src/features/tasks/board/card/__tests__/CardModal.test.tsx` (только мок, AC-17), `frontend/src/features/tasks/board/card/__tests__/CardFields.test.tsx` и `frontend/src/features/tasks/board/__tests__/BoardsPage.test.tsx` (только мок, Step 1), `frontend/src/pages/hr/__tests__/HRDailyReports.test.tsx` (новый), `frontend/src/pages/hr/__tests__/HRProjectStaffReports.test.tsx` (новый), `frontend/src/api/__tests__/projectDailyReports.test.ts` (новый).
- Run-only: `src/pages/hr/__tests__/HRTaskDetailTransfer.test.tsx`, `src/pages/hr/__tests__/HRTasks.test.tsx` (окно карточки там замокано целиком — `vi.mock('@/features/tasks/board/card/StandaloneCardModal')`, `:20`), `src/api/__tests__/tasksExport.test.ts`, сторож словаря, сторож UX (G-12а).
- Снимок (последний шаг): оба словаря, `tsc.txt`; контрольные суммы — все файлы задачи, кроме словарей (`api/tasks.ts` — в сумме: R4.6 его не правит).

**Interfaces:**
- `fetchProjectDailyReports(projectId: number, dateFrom: string, dateTo: string): Promise<ProjectDailyReportRow[]>` — `api.get(\`${BASE}projects/${projectId}/daily-reports/\`, { params: { date_from, date_to } })`.
- `type ProjectDailyReportRow = Omit<DailyReport, 'comment'> & { comment: string | null; task_summary: string; task_visible: boolean; site_id: number | null; site_name: string | null; site_block_id: number | null; site_block_name: string | null }`.
- `TaskDailyReporting({ …прежние, mayReport? })`: `mayReport` задан → он решает право (кнопка, редактор объёма); без объёмов: `true` — прежний раскрытый редактор и `tasks.volumes.emptyEditable`, `false` — `tasks.volumes.emptyAskLead` без редактора; не задан — прежнее поведение и `tasks.volumes.empty`.
- `CardModal`: `<TaskDailyReporting task={task} mayReport={Boolean(task.can?.soft_edit)} onChanged={() => invalidateCard(queryClient, task.id)} />`.
- `HRDailyReports`: строки — сам массив `DailyReportBoardRow[]`; поля `key`, `summary`, `status`, `site_block_name`, `roadmap_name`, объём — `volume_type_id`, `volume_type_name`, `unit`, `planned_quantity`, `completed_quantity`; `volumeUnitLabel(unit)`; «+ Отчёт» — окно выбора из тех же строк (поиск по ключу и названию), затем `DailyReportDialog` с `defaultWorkDate` = дата страницы; после записи — `invalidateQueries(['hr-daily-report-board'])`.
- `HRProjectStaffReports`: `?tab=output` — период «с — по» (по умолчанию дата страницы); длина — **включительно, как на сервере** (У-2): `differenceInCalendarDays(parseISO(dateTo), parseISO(dateFrom)) + 1 > 93` (`date-fns`, уже в зависимостях) — запрос не уходит, подсказка; группы «объект» → «блок» («Без объекта»/«Без блока» последними), ключ — ссылка `cardUrl(task_id)` из `features/tasks/board/boardRoutes` (только при `task_visible`), дата в строке — только при периоде больше дня.

- [ ] **Step 1: моки окна карточки — три файла, только мок (AC-17).** Блок `TaskDailyReporting` в `CardModal` (спека §2.5 п.3: у любой задачи) зовёт `fetchVolumeTypes` и `fetchTaskDailyReports` (`TaskDailyReporting.tsx:106-109`, `:226-229`), окно `DailyReportDialog` — ещё `createDailyReport`, `updateDailyReport`, `deleteDailyReport`, `fetchDailyReportRevisions`, `fetchTaskVolumes` (`DailyReportDialog.tsx:33-36`). Окно карточки на **закрытом** моке `@/api/tasks` рендерят три тест-файла, и все три правятся этим шагом заранее, а не «если упадёт»: вызов внутри `queryFn` react-query проглотил бы («No export defined on the mock» уходит в ошибку запроса, retry=false), тест остался бы зелёным, а спека такое обращение считает ошибкой; найденное позже — дорогой путь И-3. Набор новых ключей — один на все три файла: `fetchTaskDailyReports`, `fetchVolumeTypes` (оба `vi.fn().mockResolvedValue([])`), `fetchTaskVolumes` (`mockResolvedValue([])`), `setTaskVolumes`, `createDailyReport`, `updateDailyReport`, `deleteDailyReport`, `fetchDailyReportRevisions` (`vi.fn()`).
  - `CardModal.test.tsx`: ключи — в объект `tasksApi` (`:18-23`); ответы по умолчанию — в `beforeEach` (`:91-95`), рядом с соседями. Причина — не `vi.clearAllMocks()`: в vitest ^3.2.4 он зовёт `mockClear`, а тот реализации не снимает (соседние `vi.fn().mockResolvedValue([])` его переживают). Ответ ставится в `beforeEach`, потому что тест, переопределивший его своим `mockResolvedValue`, иначе оставил бы своё значение следующим тестам — `clearAllMocks` его не вернёт.
  - `CardFields.test.tsx`: ключи — в объект `tasksApi` (`:16-20`); ответы — в `beforeEach` (`:90-…`), сразу после `vi.clearAllMocks()`.
  - `BoardsPage.test.tsx`: новые функции — одним объектом `const reportsApi = vi.hoisted(() => ({ … }))` рядом с `fetchTask`, в литерал мока (`:20`) — `...reportsApi`; ответы — в `beforeEach` (`:96-97`) сразу после `vi.clearAllMocks()`, как у двух соседей.
  Проверки (`expect`, `it`) во всех трёх не трогать — правка только моков. `cd /c/Users/User/Desktop/HTQ-Web/frontend && npx vitest run src/features/tasks/board/card/__tests__/CardModal.test.tsx src/features/tasks/board/card/__tests__/CardFields.test.tsx src/features/tasks/board/__tests__/BoardsPage.test.tsx` — зелёные и до вставки блока. После Step 7 (блок в окне) — снова зелёные. Поиск сообщения «No export is defined on the mock» в выводе vitest ничего не доказывает: `createTestQueryClient` (`test/renderWithProviders.tsx:24-32`) работает без логгера, а react-query v5 ошибку `queryFn` не печатает. Поэтому полнота моков проверяется **статически** — сверкой имён, которые файлы окна импортируют из `@/api/tasks`, с текстом мока каждого теста. Скрипт (служебный, только в `.superpowers/r4-snap/R4.5/`):
  ```bash
  cd /c/Users/User/Desktop/HTQ-Web && mkdir -p .superpowers/r4-snap/R4.5 && cat > .superpowers/r4-snap/R4.5/mock-keys.mjs <<'JS'
  // node mock-keys.mjs <тест> <исходник>... — печатает MISSING <тест> <имя> для каждого
  // имени-значения из `import {…} from '@/api/tasks'` исходников, которого нет в тесте.
  import { readFileSync } from 'node:fs';
  const [test, ...sources] = process.argv.slice(2);
  const body = readFileSync(test, 'utf8');
  const names = new Set();
  for (const src of sources) {
    const text = readFileSync(src, 'utf8');
    for (const m of text.matchAll(/import\s+(type\s+)?\{([^}]*)\}\s*from\s*'@\/api\/tasks'/g)) {
      if (m[1]) continue;                                   // import type { … } — не значения
      for (const raw of m[2].split(',')) {
        const n = raw.trim();
        if (!n || n.startsWith('type ')) continue;
        names.add(n.split(/\s+as\s+/)[0]);
      }
    }
  }
  let missing = 0;
  for (const n of [...names].sort()) {
    if (!new RegExp(`\\b${n}\\b`).test(body)) { console.log(`MISSING ${test} ${n}`); missing += 1; }
  }
  process.exit(missing ? 1 : 0);
  JS
  cd frontend/src && W="components/tasks/TaskDailyReporting.tsx components/tasks/DailyReportDialog.tsx"
  for t in features/tasks/board/card/__tests__/CardModal.test.tsx features/tasks/board/card/__tests__/CardFields.test.tsx features/tasks/board/__tests__/BoardsPage.test.tsx; do
    node ../../.superpowers/r4-snap/R4.5/mock-keys.mjs "$t" features/tasks/board/card/CardModal.tsx $W
  done
  ```
  Ожидание — **ни одной строки `MISSING`** (у каждого вызова код выхода 0). Это проверка набора ключей заранее, на прежних импортах. В Step 8 тот же скрипт гоняется на итоговых импортах (после Step 7) и шире — ещё по трём новым тестам (`CardModalDailyReport.test.tsx`, `HRDailyReports.test.tsx`, `HRProjectStaffReports.test.tsx`, команда — там). Если реализация добавила в файлы окна или страниц новый импорт из `@/api/tasks`, его ключ дописывается в мок соответствующего теста до снимка. `CardModal.tsx` стоит в списке исходников на случай, если R4.5 добавит в него прямой импорт из `@/api/tasks` (сейчас его нет; функции подкомпонентов окна вроде `LabelsPopover` прежние моки уже покрывают — тесты зелёные до волны). Другой файл, рендерящий окно на закрытом моке, найденный при прогоне, — стоп и вопрос контроллеру: его нет в списке файлов задачи.
- [ ] **Step 1а: каркас моков новых тестов R4.5 (Steps 2–5).** Все моки — **закрытые** и названы явно, по образцу соседних тестов страниц (`HRTasks.test.tsx:15`, `HRTaskDetailTransfer.test.tsx:18`, `:53`) и окна (`CardModal.test.tsx:16-29`). Иначе `TasksLayout` и `usePermissions` пойдут в настоящий axios-клиент в jsdom, а `canEditDailyReport` / `canReportOnTask` получат не то право, которого ждут AC-10, AC-11:
  - `vi.mock('@/api/tasks', () => tasksApi)` — объект `vi.hoisted`, ключи — **все** имена-значения, которые проверяемый файл и открываемые им окна импортируют из `@/api/tasks` (полноту доказывает `mock-keys.mjs` в Step 8): у `TaskDailyReporting.test.tsx` и `CardModalDailyReport.test.tsx` — импорты `TaskDailyReporting.tsx` и `DailyReportDialog.tsx` (`fetchTaskDailyReports`, `fetchVolumeTypes`, `setTaskVolumes`, `createDailyReport`, `updateDailyReport`, `deleteDailyReport`, `fetchDailyReportRevisions`, `fetchTaskVolumes`) плюс прежние ключи каркаса `CardModal.test.tsx`; у `HRDailyReports.test.tsx` — импорты `HRDailyReports.tsx` (`fetchDailyReportBoard`, `createDailyReport`) **и** `DailyReportDialog.tsx` (окно открывается в AC-10, AC-11) плюс `fetchTasks` — шпион, что не вызывается; у `HRProjectStaffReports.test.tsx` — импорты `HRProjectStaffReports.tsx` (`fetchStaffReportProjects`, `fetchProjectStaffBoard`, `fetchProjectStaffReport`, новый `fetchProjectDailyReports`) и `ProjectStaffReportDialog.tsx`;
  - `vi.mock('@/components/tasks/TasksLayout', () => ({ TasksLayout: ({ children }) => <div>{children}</div> }))` — у обеих страниц (как `AutomationPage.test.tsx:16-18`);
  - `vi.mock('@/hooks/usePermissions', () => ({ usePermissions: () => permissions() }))` с `const permissions = vi.hoisted(() => vi.fn(() => ({ atLeast: () => false, can: () => false })))` — тест, которому нужно право администратора, ставит `permissions.mockReturnValue({ atLeast: (m, l) => m === 'tasks' && l === 'admin', can: () => true })`;
  - `vi.mock('@/hooks/useActiveProfile', () => ({ useActiveProfile: () => ({ activeProfile: { id: '7' }, isLoggedIn: true }) }))` — `id` строкой, как у соседей (`Number(activeProfile.id)` в компонентах); автор отчётов в фикстурах — `author_id: 7`, когда тесту нужна правка своего отчёта;
  - `vi.mock('@/api/client', () => ({ default: api }))` с `api` из `vi.hoisted`, у которого `get` по умолчанию `mockResolvedValue({ data: {} })` (как `HRTaskDetailTransfer.test.tsx:53`) — страховка от неназванной ручки, а не источник данных;
  - `vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn(), info: vi.fn() } }))`.
  Каждый `it`, открывающий окно отчёта, проверяет, что окно действительно сходило за данными: `expect(tasksApi.fetchTaskDailyReports).toHaveBeenCalledWith(<id задачи>)` (и `fetchTaskVolumes`, где окно их грузит) — так проглоченная react-query ошибка мока не останется незамеченной.
- [ ] **Step 2: `TaskDailyReporting.test.tsx`:**
  - `it('без mayReport — право по canReportOnTask, текст «Плановый объём не задан…», «попросите руководителя» нет')` (AC-6);
  - `it('mayReport=true у не участника — «Отчитаться» активна')` (AC-2 на уровне компонента);
  - `it('mayReport=false у исполнителя по зеркалу — кнопка выключена, редактора нет')` (AC-3);
  - `it('без объёмов: mayReport=true — редактор и «Задайте плановый объём…»; false — «попросите руководителя», редактора нет')` (AC-4).
- [ ] **Step 3: `CardModalDailyReport.test.tsx`** (каркас — как `CardModal.test.tsx`: `vi.hoisted` мок `@/api/tasks`):
  - `it('с объёмами и can.soft_edit — блок и активная «Отчитаться», клик открывает окно этой задачи')` (AC-1);
  - `it('глава отдела (зеркало не пускает), soft_edit true — кнопка активна')` (AC-2);
  - `it('исполнитель по зеркалу, soft_edit false — кнопка выключена')` (AC-3);
  - `it('без объёмов — редактор у вправе, подсказка у не вправе')` (AC-4);
  - `it('запись отчёта → invalidateCard этой задачи')` — шпион на `card/hooks.invalidateCard` или проверка `invalidateQueries` по ключам карточки, досок и ленты (AC-5).
- [ ] **Step 4: `HRDailyReports.test.tsx`** (каркас моков выше: `@/api/tasks` с ключами `HRDailyReports.tsx` и `DailyReportDialog.tsx` плюс шпион `fetchTasks`, `TasksLayout`, `usePermissions`, `useActiveProfile`, `@/api/client`, `sonner`):
  - `it('две строки в двух блоках → две группы, ключ, название, статус, объект/блок/пакет, «сделано / план» с единицей')` (AC-7);
  - `it('поиск по ключу и названию, фильтр участка; подача из строки — createDailyReport с датой страницы')` (AC-8);
  - `it('пустой ответ — текст пустоты, «+ Отчёт» выключена с подсказкой')` (AC-9);
  - `it('«+ Отчёт»: выбор из строк сводки с поиском → DailyReportDialog с датой страницы, fetchTasks не вызван')` (AC-10);
  - `it('окно выбора — ровно строки ответа сводки, сколько бы их ни было')` (AC-11а);
  - `it('DailyReportDialog без defaultWorkDate — сегодня')` (AC-11; можно отдельным `describe` над самим `DailyReportDialog`).
- [ ] **Step 5: `HRProjectStaffReports.test.tsx`** (каркас моков выше: `@/api/tasks` с ключами `HRProjectStaffReports.tsx` и `ProjectStaffReportDialog.tsx`, `TasksLayout`, `usePermissions`, `useActiveProfile`, `@/api/client`, `sonner`):
  - `it('по умолчанию «Численность», как раньше; ?tab=output — запрос daily-reports с date_from=date_to=дата')` (AC-12);
  - `it('группы объект → блок, «Без объекта» последней; ссылка только при task_visible; дата — только у периода больше дня')` (AC-13);
  - `it('2026-09-01…2026-12-03 (94 дня включительно) — запрос не уходит, подсказка; 2026-09-01…2026-12-02 (93) — запрос уходит с этими датами')` (AC-14; те же пары, что `test_period_validation` R4.2, У-2);
  - `it('смена проекта или периода — новый запрос; пустой ответ — текст пустоты')` (AC-15).
- [ ] **Step 5а: `src/api/__tests__/projectDailyReports.test.ts`** — адрес и параметры функции на моке `@/api/client` (образец `api/__tests__/hrWizardApi.test.ts:8`, `tasksExport.test.ts`): страницу `HRProjectStaffReports.test.tsx` мокает `@/api/tasks` целиком, поэтому контракт с ручкой R4.2 иначе не проверяет ни один тест.
  - `it('fetchProjectDailyReports — GET tasks/v1/projects/7/daily-reports/ с params date_from, date_to; ответ — массив строк')` — `api.get.mockResolvedValueOnce({ data: [ROW] })`; `expect(api.get).toHaveBeenCalledWith(expect.stringMatching(/tasks\/v1\/projects\/7\/daily-reports\/$/), { params: { date_from: '2026-09-01', date_to: '2026-12-02' } })`; результат `toEqual([ROW])`. Путь совпадает с путём R4.2 (`projects/<int:project_id>/daily-reports/` — одно из двух написаний).
- [ ] **Step 6: FAIL.** `cd /c/Users/User/Desktop/HTQ-Web/frontend && npx vitest run src/components/tasks/__tests__/TaskDailyReporting.test.tsx src/features/tasks/board/card/__tests__/CardModalDailyReport.test.tsx src/pages/hr/__tests__/HRDailyReports.test.tsx src/pages/hr/__tests__/HRProjectStaffReports.test.tsx src/api/__tests__/projectDailyReports.test.ts`.
- [ ] **Step 7: Реализация** по Interfaces: сначала `types/tasks.ts` и `api/tasks.ts`, затем `TaskDailyReporting`/`DailyReportDialog`, `CardModal`, `HRDailyReports` (починка — до «+ Отчёт»), `HRProjectStaffReports`, словари.
- [ ] **Step 8: PASS.** `cd /c/Users/User/Desktop/HTQ-Web/frontend && npx vitest run src/components/tasks/__tests__/TaskDailyReporting.test.tsx src/features/tasks/board/card/__tests__/CardModalDailyReport.test.tsx src/features/tasks/board/card/__tests__/CardModal.test.tsx src/pages/hr/__tests__/HRDailyReports.test.tsx src/pages/hr/__tests__/HRProjectStaffReports.test.tsx src/pages/hr/__tests__/HRTaskDetailTransfer.test.tsx src/pages/hr/__tests__/HRTasks.test.tsx src/api/__tests__/tasksExport.test.ts src/lib/i18n/__tests__/translationKeys.test.ts src/lib/ux/__tests__/uxContract.test.ts src/features/tasks/board/card/__tests__/CardFields.test.tsx src/features/tasks/board/__tests__/BoardsPage.test.tsx src/api/__tests__/projectDailyReports.test.ts` — зелёные (AC-16); у `uxContract.test.ts` падают только тесты из списка R4.0 (G-12а). `cd /c/Users/User/Desktop/HTQ-Web && sha256sum -c .superpowers/r4-snap/R4.4/exclusive.sha256` — все `OK`.
  Сверка моков на итоговых импортах (скрипт Step 1) — ни одной строки `MISSING`:
  ```bash
  cd /c/Users/User/Desktop/HTQ-Web/frontend/src && M=../../.superpowers/r4-snap/R4.5/mock-keys.mjs && W="components/tasks/TaskDailyReporting.tsx components/tasks/DailyReportDialog.tsx"
  for t in features/tasks/board/card/__tests__/CardModal.test.tsx features/tasks/board/card/__tests__/CardFields.test.tsx features/tasks/board/__tests__/BoardsPage.test.tsx features/tasks/board/card/__tests__/CardModalDailyReport.test.tsx components/tasks/__tests__/TaskDailyReporting.test.tsx; do
    node $M "$t" features/tasks/board/card/CardModal.tsx $W
  done
  node $M pages/hr/__tests__/HRDailyReports.test.tsx pages/hr/HRDailyReports.tsx components/tasks/DailyReportDialog.tsx
  node $M pages/hr/__tests__/HRProjectStaffReports.test.tsx pages/hr/HRProjectStaffReports.tsx components/tasks/ProjectStaffReportDialog.tsx
  ```
  Источники у каждого теста — ровно те файлы, что он рендерит: окно карточки (`CardModal.tsx` + `$W`, блок отчёта и его окно) — для пяти тестов цикла; страница `/tasks/daily` — `HRDailyReports.tsx` и открываемое ею `DailyReportDialog.tsx`, **без** `TaskDailyReporting.tsx` (страница его не импортирует, и его `fetchVolumeTypes`/`setTaskVolumes` в мок этого теста по Step 1а не входят); «Выработка» — `HRProjectStaffReports.tsx` и `ProjectStaffReportDialog.tsx`. Если Step 7 добавит странице импорт `TaskDailyReporting.tsx`, его файл дописывается в строку этого теста, а ключи — в мок, до снимка.
- [ ] **Step 9: tsc и eslint.**
  - полный tsc по G-9 в `.superpowers/r4-snap/R4.5/tsc.txt`: число **≤ `R4.4/tsc.txt` − 17**, `grep -c "HRDailyReports" …/R4.5/tsc.txt` = 0;
  - `cd /c/Users/User/Desktop/HTQ-Web/frontend && npx eslint -c eslint.ci.config.js src/components/tasks/TaskDailyReporting.tsx src/components/tasks/DailyReportDialog.tsx src/features/tasks/board/card/CardModal.tsx src/pages/hr/HRDailyReports.tsx src/pages/hr/HRProjectStaffReports.tsx src/api/tasks.ts src/types/tasks.ts src/components/tasks/__tests__/TaskDailyReporting.test.tsx src/features/tasks/board/card/__tests__/CardModalDailyReport.test.tsx src/features/tasks/board/card/__tests__/CardModal.test.tsx src/features/tasks/board/card/__tests__/CardFields.test.tsx src/features/tasks/board/__tests__/BoardsPage.test.tsx src/pages/hr/__tests__/HRDailyReports.test.tsx src/pages/hr/__tests__/HRProjectStaffReports.test.tsx src/api/__tests__/projectDailyReports.test.ts` — 0 ошибок.
- [ ] **Step 10: Снимок** обоих словарей в `.superpowers/r4-snap/R4.5/`; затем
  ```bash
  cd /c/Users/User/Desktop/HTQ-Web && sha256sum frontend/src/components/tasks/TaskDailyReporting.tsx frontend/src/components/tasks/DailyReportDialog.tsx frontend/src/features/tasks/board/card/CardModal.tsx frontend/src/pages/hr/HRDailyReports.tsx frontend/src/pages/hr/HRProjectStaffReports.tsx frontend/src/types/tasks.ts frontend/src/api/tasks.ts frontend/src/components/tasks/__tests__/TaskDailyReporting.test.tsx frontend/src/features/tasks/board/card/__tests__/CardModalDailyReport.test.tsx frontend/src/features/tasks/board/card/__tests__/CardModal.test.tsx frontend/src/features/tasks/board/card/__tests__/CardFields.test.tsx frontend/src/features/tasks/board/__tests__/BoardsPage.test.tsx frontend/src/pages/hr/__tests__/HRDailyReports.test.tsx frontend/src/pages/hr/__tests__/HRProjectStaffReports.test.tsx frontend/src/api/__tests__/projectDailyReports.test.ts > .superpowers/r4-snap/R4.5/exclusive.sha256
  ```
- [ ] **Step 11: Commit** (контроллер, в К-1, после R4.4; словари — из снимка R4.5, `api/tasks.ts` — из дерева (R4.5 последняя в его цепочке), прочие — из дерева после `cd /c/Users/User/Desktop/HTQ-Web && sha256sum -c .superpowers/r4-snap/R4.5/exclusive.sha256`; статус `cc:WIP`):
  ```
  feat(tasks): ежедневный отчёт в окне карточки, починка /tasks/daily, вкладка «Выработка»

  Право в окне — task.can.soft_edit; «+ Отчёт» — из строк той же сводки с
  датой страницы; выработка проекта по объектам и блокам, ссылка на
  карточку только у видимых задач.

  Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
  ```
- [ ] **Step 12 (контроллер, К-2):** спека §2.5 AC-18 — 1280 и 390 px; учётки, задачи и период — из вывода пробника «Подготовка данных для К-2», шаг 5:
  - исполнитель `task` открывает `task` на доске (`?card=<id>`) и отчитывается из окна карточки; у `task without volumes` в окне — редактор объёма;
  - отчёт виден на `/tasks/daily` (дата страницы — сегодня);
  - владелец `project` открывает `/tasks/project-daily?tab=output`, выбирает этот проект и **период `lo … hi` из вывода**: видны новый отчёт исполнителя и отчёт задачи `foreign task` — у неё ключ **текстом, без ссылки** и без комментария (владелец её не видит, `task_visible: false`); у видимых задач ключ — ссылка на карточку;
  - `watcher` открывает `task without volumes` на своей доске: в окне — «попросите руководителя», «Отчитаться» выключена; на полной странице задачи `/tasks/<id>` — прежний текст без подсказки.
  Прошла — `cc:完了 [<коммит>]`.

---

### Task R4.6: Шаблоны автоматизации в интерфейсе (п.12) `[tdd:required]`

**Lane:** B. **Depends:** R4.5 (старт — после снимка R4.5: словари — правка поверх него). Коммит — в К-1 после коммита R4.5, то есть после R4.3 с контрактом шаблонов (отступление 1). Спека §2.6, G-5, G-16.

**Files:**
- Modify: `frontend/src/features/tasks/board/automation/api.ts` — `templates.{list,fromRule,remove,share,unshare,shared,copyShared,draft}`, `boardParam(key)`, ключи кэша `['tasks','automation-templates']`, `['tasks','automation-template-shared', token]`.
- Modify: `…/automation/types.ts` — `AutomationTemplate`, `SharedTemplate`, `TemplateDraft`, `RemovedRef`, `RefNames`.
- Modify: `…/automation/phrases.ts` — `REQUIRED_MARK = '__required'`, `unmark(step, name)`, `stripMarks(draft)`, `marksFromRemoved(draft, removed)`; `missingSlots` читает пометку шага.
- Modify: `…/automation/refs.tsx` — `PERSON_PARAMS`, `PEOPLE_PARAMS` (экспорт), `personIds` по ним и по `ReadonlyArray<Pick<Automation, 'trigger' | 'conditions' | 'actions'>>`, проп `extraSteps` провайдера.
- Modify: `…/automation/SlotEditor.tsx` — кнопка «Оставить: <пустой вариант>» у помеченного `optional`-места, в т.ч. рядом с `NoOptions`.
- Modify: `…/automation/AutomationPage.tsx` — раздел `templates`, `openBuilder` всегда снимает `template`, `?template=` при `edit=new`, `key` конструктора `${edit}:${recipe}:${template}`, запрос шаблонов для `extraSteps` — **только** на разделе `templates` и в конструкторе с `?template=` (условие `enabled` — Interfaces).
- Modify: `…/automation/AutomationBuilder.tsx` — `templateId`, `draft` после `refs.ready`, плашка «Убрано…», пометки из `removed`, `stripMarks` перед отправкой.
- Modify: `…/automation/AutomationList.tsx` — «Сохранить как шаблон» у каждого смотрящего.
- Create: `…/automation/TemplatesSection.tsx`, `…/automation/SharedTemplatePage.tsx` (с чистой экспортируемой `refsFromSnapshot`). Страница общего шаблона рендерится **внутри `TasksLayout`** (спека §2.6 п.5): `<TasksLayout title={t('tasks.nav.tasks', 'Задачи')}>…</TasksLayout>` вокруг всех трёх состояний — загрузка, 404, шаблон, — как `AutomationPage.tsx:64`, `:96`, `:129` оборачивает себя сам; маршрут в `routeDefinitions.ts` обёртки не добавляет.
- Modify: `frontend/src/features/tasks/board/boardRoutes.ts` — `'templates'` в `AutomationSection`.
- Modify: `frontend/src/app/routing/routeDefinitions.ts`, `frontend/src/app/routing/lazyPages.ts` — `/tasks/automation/shared/:token` (`requiresAuth`, лениво).
- Modify: `frontend/src/lib/telemetry.ts` — `SECRET_SEGMENT` (`:44`) знает `automation-templates/shared` и `tasks/automation/shared`.
- Modify: `frontend/src/api/client.ts` — `maskSecretUrl(url)` в строках `:251` и `:339`, импорт из `@/lib/telemetry`; других правок нет.
- Modify: словари — ключи R4.6 из таблицы «Общие файлы».
- Tests: `frontend/src/features/tasks/board/automation/__tests__/AutomationTemplates.test.tsx` (новый), `…/automation/__tests__/SharedTemplatePage.test.tsx` (новый), `frontend/src/lib/telemetry.test.ts` (дописать), `frontend/src/api/client.secretUrl.test.ts` (новый).
- Run-only: `…/automation/__tests__/phrases.test.ts`, `AutomationPage.test.tsx`, `AutomationRecipes.test.tsx`, `AutomationSections.test.tsx`, `buttons.test.tsx`, `src/api/client.test.ts`, `src/api/client.forbidden.test.ts`, `src/app/routing/routeDefinitions.test.ts`, `src/components/__tests__/RadixLayerStack.test.tsx`, сторож словаря, сторож UX `src/lib/ux/__tests__/uxContract.test.ts` (G-12а); потребители `automation/api.ts`/`automation/hooks.ts` вне раздела — `src/features/tasks/board/card/__tests__/CardModal.test.tsx`, `src/features/tasks/board/card/__tests__/CardFields.test.tsx`, `src/features/tasks/board/card/__tests__/TasksRequestsPanel.test.tsx`, `src/features/tasks/board/__tests__/BoardsPage.test.tsx`, `src/features/tasks/board/__tests__/BoardHeader.test.tsx`. Эти пять файлов принадлежат R4.5 (`CardModal.test.tsx`, `CardFields.test.tsx`, `BoardsPage.test.tsx` — в её `exclusive.sha256`) или никому; R4.6 их не правит. Падение в них — дефект R4.6: исправление — в собственных файлах R4.6 (`automation/api.ts`, `types.ts` и прочих из её списка; `card/CardButtonsBlock.tsx`, `automation/hooks.ts`, `BoardButtonsBar.tsx` не входят ни в одну задачу волны и не правятся), то есть И-2; если исправить можно только правкой этих тестов или файлов R4.5 — И-3.
- Снимков нет: R4.6 — последняя в цепочке словарей. Последним шагом — только `tsc.txt` (для К-1).

**Interfaces:**
- Запрос шаблонов в `AutomationPage` (для `extraSteps` провайдера ссылок) — `useQuery` с ключом `['tasks','automation-templates']` и **`enabled: section === 'templates' || (edit === 'new' && Boolean(templateParam))`** (спека §2.6 п.3). На прочих разделах и в конструкторе без `?template=` запроса `automation-templates` нет вовсе — на этом стоят прогоны без правок `AutomationPage.test.tsx` (`:65-81`: незнакомый GET → `reject`), `AutomationRecipes.test.tsx`, `AutomationSections.test.tsx`, `buttons.test.tsx`; отдельного правила «как показывать ошибку списка шаблонов вне раздела» поэтому нет. `extraSteps` без данных — пустой массив (`data ?? []`). Проверка — `it('на разделе «Правила» и в конструкторе ?edit=new без template запроса automation-templates нет')` в `AutomationTemplates.test.tsx` (к §2.6 п.3, сверх AC-4а): среди вызовов `api.get` нет адреса с `automation-templates`; на `…/automation/templates` и на `?edit=new&template=5` — есть, ровно один.
- `templates.draft(id: number, key: SharedBoardKey)` → `api.get(path(\`automation-templates/${id}/draft\`), { params: { board: boardParam(key) } })`, `boardParam = (k) => \`${k.kind}:${k.id}\``; `personal` не шлётся никогда.
- `marksFromRemoved(draft, removed)` — сразу при загрузке: строки `required: true` → имя параметра в `__required` шага по пути `trigger.<п>` / `conditions.<i>.<п>` / `actions.<i>.<п>`; `required: false` пометок не дают. `missingSlots(spec, params)` (сигнатура прежняя): видимое место из `params.__required` — обязательное даже при `optional`. `unmark(step, name)` убирает имя, пустой список — вместе с ключом. `stripMarks(draft)` — копия без `__required` во всех шагах.
- `refsFromSnapshot(refNames, { labels, people, catalog, t }): AutomationRefs` — по спеке §2.6 п.5 (поля → `BoardFieldDef` с `color: null`, шаблоны → `{id, title, items: []}`, колонки — `TASK_STATUS_ORDER`, `rememberPerson` — пустая функция).
- Ключи: `tasks.automation.keepEmpty.button` («Оставить: {{value}}»), `…keepEmpty.labels`, `…keepEmpty.people`; `tasks.automation.sections.templates`; `tasks.automation.templates.*`; `tasks.automation.shared.*`.

- [ ] **Step 1: `telemetry.test.ts` (дописать)** — `it('маскирует токен шаблона в адресе страницы и API, хвост /copy и query остаются; адрес раздела «Мои шаблоны» не меняется')` (AC-17, три адреса спеки).
- [ ] **Step 2: `client.secretUrl.test.ts`** — по образцу подмены `api.defaults.adapter` в `api/client.test.ts:29-56`, `console.error`/`console.warn` — `vi.spyOn`:
  - `it('500 на shared/<токен> — в console.error нет токена, есть shared/***')` (AC-17а а);
  - `it('403 после обновления на shared/<токен>/copy — console.warn без токена, с shared/***/copy')` — `axios.post` обновления замокан, повтор снова 403 (AC-17а б);
  - `it('500 на boards/automation/7 — адрес без изменений')` (AC-17а в).
- [ ] **Step 3: `AutomationTemplates.test.tsx`** (мок `@/api/client` по адресам; каркас страницы — как `AutomationPage.test.tsx`; таймеры — G-«Таймеры»):
  - `it('«Сохранить как шаблон» у смотрящего без права правки, прочие действия скрыты')` (AC-1);
  - `it('окно с именем автоматизации → fromRule(id, name), тост; пустое имя — кнопка недоступна')` (AC-2);
  - `it('раздел «Мои шаблоны» в меню, адрес …/automation/templates')` (AC-3);
  - `it('фразы шаблонов, «Уже есть на доске» по фразе и виду; люди только из шаблона — один запрос people с их ids, имя вместо #41')` (AC-4);
  - `it('assignee_ids create_task — в ids запроса people и имя во фразе; на разделе «Правила» без extraSteps — то же')` и `it('сторож PERSON_PARAMS/PEOPLE_PARAMS по PHRASES; подменный слот people с новым именем валит проверку')` (AC-4а);
  - `it('на разделе «Правила» и в конструкторе ?edit=new без template запроса automation-templates нет')` (к §2.6 п.3, условие `enabled` из Interfaces);
  - `it('«Применить» только при canEdit → …/automation/<раздел вида>?edit=new&template=<id>')` (AC-5);
  - `it('draft после refs.ready с params {board: "department:7"} и {board: "project:3"}; шаги, имя, иконка из ответа')` (AC-6);
  - `it('плашка «Убрано…»: 2 человека, 1 поле, 1 вариант; пустой removed — без плашки')` (AC-7);
  - `it('required: true держит место (label_added), без строки removed — сохраняется сразу, required: false — не держит')` (AC-8);
  - `it('«Оставить: …»')` — параметризован по случаям (а)…(е) AC-8а;
  - `it('вид шаблона не совпал с разделом — пустой черновик; 422 outdated — тост с текстом сервера и пустой черновик')` (AC-9);
  - `it('edit=new&recipe=x&template=5 — берётся шаблон')` (AC-10);
  - `it('?template= не залипает после сохранения и отмены; openBuilder("new", "x") снимает template')` (AC-10а);
  - `it('«Поделиться» — origin + path в буфер, предупреждение у уже общего; «Закрыть ссылку» → unshare')` (AC-11);
  - `it('«Удалить» с подтверждением → remove и перечитывание')` (AC-12);
  - `it('missingSlots без __required — как раньше')` (AC-19);
  - `it('пометка едет с шагом при переносе и удалении соседа, пропадает с шагом')` (AC-20);
  - `it('смена типа помеченного шага — пометки нет')` (AC-21);
  - `it('тело создания без __required — глубокий обход')` (AC-22);
  - `it('incomplete и подсветка Phrase по __required')` (AC-23).
- [ ] **Step 4: `SharedTemplatePage.test.tsx`:**
  - `it('имя, автор, фраза; поле, вариант, шаблон чек-листа — из ref_names, человек — из people?ids=; запросов к boards/…/settings|fields|automation нет')` (AC-13, мок `api.get` по списку адресов; шпионы на `useBoardSettings`/`useBoardFieldDefs`);
  - `it('refsFromSnapshot: options [{id, name, color: null}] в порядке снимка, templates [{id, title, items: []}]')` (AC-13);
  - `it('«Сохранить себе» → copyShared, тост; кнопка недоступна во время запроса')` (AC-14);
  - `it('404 — «Ссылка не работает…», кнопки сохранения нет')` (AC-15);
  - `it('is_own — «Это ваш шаблон»')` (AC-16);
  - `it('страница внутри TasksLayout — и в состоянии 404')` — `vi.mock('@/components/tasks/TasksLayout', () => ({ TasksLayout: ({ title, children }) => <div data-testid="tasks-layout" data-title={title}>{children}</div> }))`; `getByTestId('tasks-layout')` содержит имя шаблона, а при 404 — текст «Ссылка не работает…» (спека §2.6 п.5);
  - `it('токена нет ни в console.*, ни в localStorage.setItem')` (AC-17).
- [ ] **Step 5: FAIL.** `cd /c/Users/User/Desktop/HTQ-Web/frontend && npx vitest run src/lib/telemetry.test.ts src/api/client.secretUrl.test.ts src/features/tasks/board/automation/__tests__/AutomationTemplates.test.tsx src/features/tasks/board/automation/__tests__/SharedTemplatePage.test.tsx`.
- [ ] **Step 6: Реализация** — порядок: `telemetry.ts` и `client.ts`; `types.ts`, `api.ts`; `phrases.ts` (пометки) и `refs.tsx` (`personIds`, `extraSteps`); `SlotEditor`; `AutomationBuilder`, `AutomationList`, `TemplatesSection`, `AutomationPage`, `boardRoutes`; `SharedTemplatePage`, маршрут и `lazyPages`; словари. После `phrases.ts` — сразу `phrases.test.ts` без правок (AC-18, AC-19).
- [ ] **Step 7: PASS.** `cd /c/Users/User/Desktop/HTQ-Web/frontend && npx vitest run src/lib/telemetry.test.ts src/api/client.secretUrl.test.ts src/api/client.test.ts src/api/client.forbidden.test.ts src/features/tasks/board/automation/__tests__/AutomationTemplates.test.tsx src/features/tasks/board/automation/__tests__/SharedTemplatePage.test.tsx src/features/tasks/board/automation/__tests__/phrases.test.ts src/features/tasks/board/automation/__tests__/AutomationPage.test.tsx src/features/tasks/board/automation/__tests__/AutomationRecipes.test.tsx src/features/tasks/board/automation/__tests__/AutomationSections.test.tsx src/features/tasks/board/automation/__tests__/buttons.test.tsx src/app/routing/routeDefinitions.test.ts src/components/__tests__/RadixLayerStack.test.tsx src/lib/i18n/__tests__/translationKeys.test.ts src/lib/ux/__tests__/uxContract.test.ts src/features/tasks/board/card/__tests__/CardModal.test.tsx src/features/tasks/board/card/__tests__/CardFields.test.tsx src/features/tasks/board/card/__tests__/TasksRequestsPanel.test.tsx src/features/tasks/board/__tests__/BoardsPage.test.tsx src/features/tasks/board/__tests__/BoardHeader.test.tsx` — зелёные (AC-18; последние пять — потребители `automation/api.ts` вне раздела, без правок); у `uxContract.test.ts` падают только тесты из списка R4.0 (G-12а). `cd /c/Users/User/Desktop/HTQ-Web && sha256sum -c .superpowers/r4-snap/R4.4/exclusive.sha256 .superpowers/r4-snap/R4.5/exclusive.sha256` — все `OK`.
- [ ] **Step 8: tsc и eslint.**
  - полный tsc по G-9 в `.superpowers/r4-snap/R4.6/tsc.txt` — **не больше** `R4.5/tsc.txt`;
  - `cd /c/Users/User/Desktop/HTQ-Web/frontend && npx eslint -c eslint.ci.config.js src/features/tasks/board/automation/api.ts src/features/tasks/board/automation/types.ts src/features/tasks/board/automation/phrases.ts src/features/tasks/board/automation/refs.tsx src/features/tasks/board/automation/SlotEditor.tsx src/features/tasks/board/automation/AutomationPage.tsx src/features/tasks/board/automation/AutomationBuilder.tsx src/features/tasks/board/automation/AutomationList.tsx src/features/tasks/board/automation/TemplatesSection.tsx src/features/tasks/board/automation/SharedTemplatePage.tsx src/features/tasks/board/boardRoutes.ts src/app/routing/routeDefinitions.ts src/app/routing/lazyPages.ts src/lib/telemetry.ts src/api/client.ts src/lib/telemetry.test.ts src/api/client.secretUrl.test.ts src/features/tasks/board/automation/__tests__/AutomationTemplates.test.tsx src/features/tasks/board/automation/__tests__/SharedTemplatePage.test.tsx` — 0 ошибок.
- [ ] **Step 9: Commit** (контроллер, в К-1, после R4.5; все файлы — из дерева, словари — последний кусок; статус `cc:WIP`; исправления — по И-2/И-3):
  ```
  feat(tasks): шаблоны автоматизации — «Мои шаблоны», ссылка, применение к доске

  Конструктор с ?template= (живёт до первого openBuilder), пометки
  обязательных мест на шаге (__required) и явное «Оставить пустым»;
  страница общего шаблона по снимку имён; токен маскируется в телеметрии и
  в консоли общего клиента.

  Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
  ```
- [ ] **Step 10 (контроллер, К-2):** спека §2.6 AC-24 — 1280 px, главы A и B — строка `heads A/B` пробника «Подготовка данных для К-2» (разные люди, непересекающиеся поддеревья, B не видит отдел A — поэтому «чужие ссылки вычищены» и «у B нет доступа к доске A» проверяются на правильной паре, AC-24, AC-36). На доске A глава A заводит своё поле и правило с этим полем и человеком, сохраняет шаблон, делится ссылкой. Глава B открывает ссылку, сохраняет себе, применяет к доске B: поле пустое и подсвечено, плашка «Убрано…», «Сохранить» не проходит до выбора поля, после выбора — проходит. Повторная выдача ссылки у A закрывает прежнюю (404 у B). Отдельно — журнал шлюза не проверяется (на стенде nginx нет; маскировку закрывают тесты R4.3). Прошла — `cc:完了 [<коммит>]`.

---

### Task R4.7: Документация по итогам волны `[tdd:skip:docs-only]`

**Lane:** B (последней, отступление 5). **Depends:** R4.3, R4.6 — начинать, когда полоса A закончила R4.3, а полоса B — R4.6 (файлы для `STRUCTURE.md` уже в дереве). К-2 — не задача и в Depends не входит: после К-2 идёт только **коммит** R4.7. Спека §2.7.

**Перед коммитом задачи (контроллер, К-1)** — полная проверка дерева, когда обе полосы закончили R4.1…R4.6 (R4.7 в это время может идти, её файлы проверок не меняют):
- `npx tsc --noEmit -p tsconfig.app.json` — не больше `R4.6/tsc.txt` и не больше базы R4.0 минус 17;
- `npx vitest run` — падения только из списка R4.0. Новое падение разбирается по импортам упавшего файла: vitest-тесты `infra/nginx/default.conf` не читают (в `src/lib/auth/companySwitch.test.ts` он упомянут только в комментарии, `readFileSync` нет, импорт — один `./companySwitch`), поэтому правка шлюза в R4.3 фронтовые тесты не роняет, и межполосной зависимости через `default.conf` нет;
- `npx eslint . -c eslint.ci.config.js` — 0 ошибок;
- `npm run build` — бюджет не превышен;
- бэкенд — `-m pytest apps/core/tests/test_app_isolation.py apps/access/tests/test_gate.py apps/core/tests/test_invariants.py apps/tasks/tests/test_mspdi_export.py apps/tasks/tests/test_project_daily_reports_api.py apps/tasks/tests/test_automation_templates.py apps/tasks/tests/test_automation_ref_places.py apps/tasks/tests/test_automation_template_nginx.py apps/tasks/tests/test_automation_phrases_mirror.py apps/tasks/tests/test_list_scope.py htqweb/tests/test_logmask.py apps/hr/tests/test_file_share_nginx.py -q` (сторож `test_automation_phrases_mirror.py` — на дереве с законченной R4.6);
- `makemigrations --check --dry-run` — «No changes detected»;
- широкий прогон pytest — не повторяется, если `backend/` не менялся после последнего лога `wide-<n>.log` R4.3 (`EXIT=0`). Любая правка `backend/` после него — повтор `wide.sh` (G-10а).

Рост ошибок или новое падение — сверка по файлам и возврат виновной задаче **строго по И-1…И-3**. Затем — коммиты R4.1…R4.6 по снимкам, после них `git diff HEAD -- backend/apps/tasks/views.py backend/apps/tasks/urls.py backend/apps/tasks/schemas.py frontend/src/api/tasks.ts frontend/public/locales` пуст.

**Files:**
- Modify: `API.md` — раздел `apps.tasks`: `tasks/export.mspdi.xml`, `projects/{id}/daily-reports`, ручки шаблонов (спека §2.7 п.1).
- Modify: `STRUCTURE.md` — `apps/tasks/services/mspdi_export.py`, `apps/tasks/company_guard.py`, `services/automation/templates.py`, `REF_PLACES` в `catalog.py`; фронт — `TemplatesSection.tsx`, `SharedTemplatePage.tsx` (п.2).
- Modify: `CLAUDE.md` — абзац «Канбан-доски задач»: одна фраза о шаблонах автоматизации; ⚠️ о маскировке токена в трёх журналах («Файлы отдела») — пути шаблонов и свой `location` с журналом `tender_portal` в шлюзе (п.3).

- [ ] **Step 1: `API.md`** — по спеке §2.7 п.1; формулировки — по коду (`views.py`, `views_automation.py`, `urls_automation.py`), а не по памяти.
- [ ] **Step 2: `STRUCTURE.md`** — по спеке §2.7 п.2. Имена файлов сверить с деревом: `ls backend/apps/tasks/company_guard.py backend/apps/tasks/services/mspdi_export.py backend/apps/tasks/services/automation/templates.py frontend/src/features/tasks/board/automation/TemplatesSection.tsx frontend/src/features/tasks/board/automation/SharedTemplatePage.tsx`.
- [ ] **Step 3: `CLAUDE.md`** — по спеке §2.7 п.3: `AutomationTemplate`, `tasks/0039`, на бою — `migrate_companies`; ссылка — токен с SHA-256, маскируется в трёх журналах; черновик вычищает чужие ссылки по `REF_PLACES`, места с `required` держит конструктор, правило рождается только сохранением конструктора; в ⚠️ про маскировку — `automation-templates/shared`, `/tasks/automation/shared` и обязательный свой `location` с журналом `tender_portal` (одной строки `map` мало).
- [ ] **Step 4: Проверка** (из корня):
  - `for w in "export.mspdi.xml" "daily-reports?date_from" task_visible "automation-templates/shared" to-template automation_template_limit automation_template_outdated board_invalid; do grep -cF "$w" API.md; done` — каждое ≥ 1 (AC-1);
  - `for w in mspdi_export company_guard REF_PLACES SharedTemplatePage; do grep -cF "$w" STRUCTURE.md; done` — каждое ≥ 1 (AC-2);
  - `for w in AutomationTemplate tasks/0039 "automation-templates/shared"; do grep -cF "$w" CLAUDE.md; done` — каждое ≥ 1 (AC-3);
  - `git diff --stat -- API.md STRUCTURE.md CLAUDE.md` — только эти три файла.
- [ ] **Step 5: Commit** (контроллер, после К-2; + `Plans.md`: `cc:完了` у R4.4–R4.6, хеши `[<хеш8>]` у R4.0…R4.6 одной правкой, у R4.7 — `cc:完了` без хеша, отступление 3):
  ```
  docs: волна 4 — выгрузка в MS Project, выработка проекта, шаблоны автоматизации (API.md, STRUCTURE.md, CLAUDE.md)

  Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
  ```

---

### Итог волны (контроллер)

- [ ] Порядок коммитов: R4.0 → R4.1 → R4.2 → R4.3 → R4.4 → R4.5 → R4.6 (К-1, по снимкам) → `fix(…)` по И-3, если были → К-2 → R4.7. После R4.6 `git diff HEAD` по общим файлам пуст.
- [ ] К-2 пройдена: §2.4 AC-7, §2.5 AC-18, §2.6 AC-24. Файл выгрузки отдан владельцу для открытия в MS Project или ProjectLibre (спека §3 «Риски»); отказ MS Project по элементу — правка таблицы п.4а, R4.1 и AC-30 по сообщению, отдельным `fix(tasks): …`.
- [ ] `Plans.md`: строки R4.0…R4.6 — `cc:完了 [<хеш8>]` (хеши внесены в коммите R4.7), R4.7 — `cc:完了` без хеша.
- [ ] Ревью всей волны свежим проверяющим (`superpowers:requesting-code-review` / `harness-review`). Исправления — отдельными коммитами `fix(…)` в файлы задач, которым они принадлежат (И-3, шаг 3). Правка `backend/` — с повтором широкого прогона (G-10а).
- [ ] Каталог `.superpowers/r4-snap/` можно удалить после ревью. Пуш и PR — только по отдельной команде пользователя.
