# Доработки по ревью — волна 3 (кадры): план реализации

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Пункты 16, 17 и 18 дизайна. Новый сотрудник заводится пошаговым мастером. Незаконченный ввод хранится черновиком на сервере, его можно свернуть и продолжить с другого устройства. Создание карточки само заводит приказ о приёме и отправляет его на согласование либо связывает карточку с приказом, который кадровик уже завёл на кандидата. График отпусков показывается диаграммой Ганта по отделам: выходные, пересечения, добавление отпуска кликом.

**Architecture:** Бэкенд (`apps.hr` + одна функция чтения `signoff.interface`):
- `department_id` в строке графика отпусков;
- модель `EmployeeDraft` (миграция `hr/0050`, expand) и ручки `employees/draft`;
- флаг `discard_draft` и выбор `hire_order` в `POST employees/`;
- сервис `hire_order_service`: поиск, связь, создание, отправка;
- ручка `orders/hire-candidates`;
- `approval_hooks.write_order_history` под `FOR UPDATE`;
- `signoff.interface.latest_process_states`.

Фронт:
- общий каркас шкалы `components/gantt/TimelineGrid.tsx`, поверх него прежний `ResourceGantt` и новый `VacationGantt`;
- мастер `components/hr/employeeWizard/*` внутри `EmployeeFormDialog` (правка карточки не меняется);
- черновик читает `HREmployees`;
- блок выбора приказа на шаге «Проверка».

Работа делится на две полосы исполнителей A и B с непересекающимися наборами файлов. Исполнители не коммитят. Коммит на задачу контроллер делает после волны: по списку файлов задачи и снимкам общих файлов (G-«Снимки»).

**Tech Stack:** Django 5.2.7 + pytest-django (Python 3.14, корневой `.venv`, Postgres `:55432`); React 18 + Vite + TanStack Query v5 + shadcn/Radix, vitest + @testing-library/react (+ `userEvent`), `date-fns` (уже есть). Новых npm-зависимостей нет (спека G-9), контроллеру ставить в контейнер фронта стенда нечего.

**Источники и старшинство:** [дизайн](2026-11-30-review-fixes-design.md) (решения владельца 30.11, пункты 16–18) → [спека волны](2026-12-01-review-fixes-wave3-spec.md) (ред. 6, оценка 7,9; номера строк сверены с `sanzhar` @ `0dcea778`) → этот план. Поведение и критерии приёмки берутся из спеки дословно. Где план кратко пересказывает правило поведения, действует текст спеки; ссылка вида «спека §2.3 п.4» ведёт туда. План меняет раскладку работы по задачам, владение общими файлами, процессные правила порядка и проверки, а также подписи чистых помощников — это семь отступлений ниже, и **в этих семи местах главнее план, а не спека**. Других отступлений нет: всё, что план добавляет сверх них (базовый класс исключений связи, способ проверки §2.1 AC-2 при уникальном имени отдела, подготовка данных К-2), — уточнение, которое правил спеки не отменяет. В частности, отступления 3–4 действуют поверх строки 18 спеки (абзац «Межполосные зависимости»): правила «R3.4 начинается после коммита R3.1, R3.5 — после коммита R3.2, R3.6 — после коммита R3.3» и «внутри полосы следующая задача начинает правку только после коммита предыдущей» в этой волне **не действуют**. Вместо них — старт полос с начала волны, порядок коммитов в К-1 и снимки (G-«Снимки»). Возвращаться к строке 18 спеки исполнителю не нужно.

Пути проверены по дереву 01.12: все изменяемые и «гоняемые» файлы существуют. Новые файлы помечены «новый». Каталогов `components/gantt/` и `components/hr/employeeWizard/` ещё нет. Последняя миграция `hr` — `0049_department_file_shares`.

**Отступления от спеки (семь):**

**1. `hr_documents_service.visible(spec, ctx)` — в R3.1, а не в R3.3.** По спеке `hr_documents_service.py` правят обе задачи: R3.1 (`department_id` в `line_out`) и R3.3 (публичная обёртка `visible`). Урок волны 1: одна задача на общий файл, где это возможно. Обёртка — одна функция без иных изменений (спека §2.3 п.1), она не зависит от кода R3.2–R3.3. Поэтому её заводит R3.1 и закрепляет своим тестом `test_hr_documents_visible.py` (новый). R3.3 файл не правит, а `visible` только зовёт.

**2. Весь API-слой и чистые помощники п.16–17 — в R3.5.** По спеке `api/hr.ts`, `steps.ts`, `steps.test.ts` и фабрики мока `@/api/hr` в трёх тест-файлах правят обе задачи — R3.5 и R3.6. План отдаёт R3.5:
- функции `fetchEmployeeDraft`, `saveEmployeeDraft`, `deleteEmployeeDraft` и `fetchHireCandidates`;
- типы черновика, `HireCandidate`, `HireOrderResult` и тип ответа создания `Employee & { hire_order?: HireOrderResult | null }` (спека §2.6 п.1);
- помощники `createsNoHireOrder(status)` и `hireOrderTitle(candidate, t)` в `steps.ts` с тестами в `steps.test.ts` (спека §2.6 AC-17 — часть про `createsNoHireOrder`; подписи приказов из AC-4 — на уровне функции). Ключи подписей лежат в пространстве R3.5 — `hr.pages.employees.wizard.orderTitle.*` (отступление 7), поэтому R3.6 их не заводит;
- заготовку `fetchHireCandidates: vi.fn(async () => [])` в фабриках мока `EmployeeFormDialog.test.tsx`, `EmployeeWizard.test.tsx`, `HREmployeesDraft.test.tsx` — сразу при их написании (спека §2.6 п.7 ставила её в R3.6).

Код R3.5 эти функции и помощники не зовёт: до R3.6 они мёртвые, и это ничего не ломает. Тест обёрток — `api/__tests__/hrWizardApi.test.ts` (новый, мок `@/api/client`). Новые тесты R3.6 (спека §2.6 AC-18 — «заготовка работает», AC-19 — «без права создания поиска нет» и прочие тесты уровня диалога) ложатся в новый `components/hr/__tests__/EmployeeWizardHireOrder.test.tsx`, а не в `EmployeeWizard.test.tsx`. Итог: R3.6 не правит ни `api/hr.ts`, ни `types/hr.ts`, ни `steps.ts`, ни `steps.test.ts`, ни три тест-файла R3.5, а только гоняет их. Проверка спеки AC-18 «тела тестов R3.5 прежние» становится строже: diff этих трёх файлов против снимка R3.5 пустой. Ожидание доступной кнопки «Создать» (`clickCreateWhenEnabled`, спека §2.5) остаётся в тестах R3.5: заготовка отвечает на `setTimeout(0)`.

**3. Полосы идут параллельно с начала волны, а межполосные Depends — это порядок коммитов.** Спека требует, чтобы R3.4 начиналась после коммита R3.1, R3.5 — после R3.2, R3.6 — после R3.3. Но исполнители не коммитят (урок волны 2). Ни один тест фронта не обращается к живому серверу: vitest мокает API, а контракт ручек задан спекой. Поэтому полоса B стартует вместе с A. Зависимость сохраняется в двух местах:
- контроллер коммитит строго в порядке R3.1 → R3.2 → R3.3 → R3.4 → R3.5 → R3.6, то есть каждая фронтовая задача уходит в историю после бэкенда, на котором стоит;
- проверки в браузере идут только в точке К-2, на закоммиченном дереве обеих полос.

Если исполнитель B видит, что контракт спеки расходится с тем, что делает A (имя поля, код ошибки), — стоп и вопрос контроллеру. Мок под догадку не подгоняется.

**4. Общие файлы внутри полосы коммитятся по снимкам.** Исполнитель после последней проверки задачи копирует её общие файлы (те, что правит и следующая задача полосы) в `.superpowers/r3-snap/<задача>/<путь в репозитории>` (каталог `.superpowers/` в `.gitignore:105`). Контроллер кладёт в индекс коммита задачи именно снимок (G-«Снимки»). Коммит каждой задачи поэтому совпадает с тем деревом, на котором исполнитель гонял её тесты, хотя в рабочем дереве к этому моменту уже лежат правки следующих задач. Какой кусок общего файла чей — таблица «Общие файлы внутри полосы».

**5. `cc:完了` у R3.4, R3.5, R3.6 — после проверки в браузере (К-2).** Коммит этих трёх задач идёт со статусом `cc:WIP`, а `cc:完了` контроллер ставит после К-2. У R3.1, R3.2, R3.3 и R3.7 браузерной проверки нет, у них `cc:完了` ставится в `Plans.md` перед своим коммитом — **без хеша**: коммит не может нести собственный хеш. Хеши R3.0…R3.6 контроллер дописывает в строки `Plans.md` одной правкой в коммите R3.7, после К-2, вместе с `cc:完了` у R3.4–R3.6 (формат `cc:完了 [<хеш8>]`, как у R1.1). Строка R3.7 остаётся `cc:完了` без хеша: её хеш дописывается в первом следующем коммите, который правит `Plans.md` (исправления ревью волны или следующая фаза).

**6. Правила проверки строже спеки.** Спека G-15 и DoD R3.4–R3.6 сверяют tsc по путям задачи (`npx tsc … | grep -E '<пути>'`), а полные проверки ставят «после коммита последней из параллельных задач». План заменяет это так:
- tsc сверяется **по полному числу ошибок** против `tsc.txt` предыдущей задачи B (G-10). Шаблон путей пропустил бы новые тест-файлы задачи и ошибки у потребителей изменённых типов. Число по путям при этом тоже не растёт — оно часть полного;
- полные проверки контроллера (К-1) идут **до** коммитов R3.1…R3.6, на дереве обеих полос, а коммиты — по снимкам (отступления 3–4);
- доработка после снимка — по правилу исправлений И-1…И-3 (G-«Снимки»);
- любая правка `backend/` после широкого прогона R3.3 повторяет его (G-11а);
- неизменность чужих файлов внутри полосы проверяется контрольными суммами (`exclusive.sha256` у R3.1, R3.2, R3.5).

Исполнитель, идущий по командам плана, выполняет и правило спеки: оно слабее.

**7. Тексты чистых помощников идут через `t`, дата подписи — по Asia/Almaty.** Спека задаёт `validateStep(step, form, t2Form, selectedUser)` и `hireOrderTitle(candidate)` без переводчика. Но подписи «Приказ …», «Приказ без номера от …» и тексты ошибок шагов — тексты интерфейса (G-7), а сторож `translationKeys.test.ts` ловит только `t('ключ')` без ключа в `ru`. Зашитый русский литерал в чистой функции он пропустил бы. Поэтому:
- подписи: `validateStep(step, form, t2Form, selectedUser, t)` и `hireOrderTitle(candidate, t)`, где `t: Translate = (key: string, defaultValue: string, values?: Record<string, unknown>) => string` (тип — из `steps.ts`; `i18next` `t` ему подходит);
- ошибки шагов — прежние ключи `hr.pages.employees.errors.*` (`EmployeeFormDialog.tsx:590-602`, уже есть в словарях) и новый `hr.pages.employees.wizard.errors.firstNameRequired`; ошибки денег — ключи `validateT2Money`, как сейчас (`:620-622`);
- подписи приказов — `hr.pages.employees.wizard.orderTitle.numbered` («Приказ {{label}}») и `…orderTitle.unnumbered` («Приказ без номера от {{date}}»); обе в пространстве R3.5;
- `steps.test.ts` передаёт поддельный `t`, который возвращает `⟦<ключ>⟧<текст по умолчанию с подстановкой>`: каждое значение ошибки и каждая подпись начинаются с `⟦`, то есть прошли через `t`. Тот же тест читает `public/locales/{ru,en}/translation.json` и проверяет, что каждый такой ключ есть в обоих словарях;
- дата «без номера от <дд.мм.гггг>» — **календарная дата `created_at` в `Asia/Almaty`** (`PLATFORM_TIME_ZONE` по умолчанию, `backend/htqweb/settings/base.py:313`), а не в зоне браузера: `Intl.DateTimeFormat('ru-RU', { timeZone: 'Asia/Almaty', day: '2-digit', month: '2-digit', year: 'numeric' }).formatToParts`, один экземпляр на модуль (как `features/bpp/format.ts:69-77`). Сервер отдаёт `created_at` моментом ISO (`hr_documents_service.py:548`). Приказ, заведённый в 23:30 по Алматы (18:30Z), подписан тем же днём, что видит кадровик, на машине в любой зоне.

---

## Полосы исполнителей

Worktree нет, дерево общее, поэтому полосы разведены **по файлам**: ни один файл (код, тест, словарь, документ) не правится обеими полосами. `Plans.md` не правит ни одна полоса, его ведёт контроллер (спека G-15). Тест-файлы «run» (гоняются без правок) правкой не считаются.

| Полоса | Задачи (порядок исполнения) | Размер | Почему так |
|---|---|---|---|
| **A** | R3.1 → R3.2 → R3.3 → R3.7 | S + L + XL + S | Весь бэкенд и весь pytest (спека G-11). Общие файлы — `apps/hr/views.py`, `apps/hr/urls.py`, `apps/hr/schemas.py`, только у R3.2 и R3.3, по очереди. `hr_documents_service.py` целиком у R3.1 (отступление 1). R3.7 (`API.md`, `STRUCTURE.md`, `CLAUDE.md`) — последней, после окончания R3.6 |
| **B** | R3.4 → R3.5 → R3.6 | L + XL + M | Цепочка общих файлов фронта: словари `frontend/public/locales/{ru,en}/translation.json` (все три задачи) и `components/hr/EmployeeFormDialog.tsx` (R3.5, R3.6). Всё прочее у каждой задачи своё (отступление 2). pytest не запускает |

Ни одну задачу B нельзя отдать A: R3.4 делит с R3.5 словари, а R3.5 делит с R3.6 словари и `EmployeeFormDialog.tsx`. Перевод R3.4 в A развёл бы словари по двум полосам. Баланс: A — S + L + XL + S, B — L + XL + M.

**Межполосные зависимости и точки контроллера** (отступление 3):
- R3.4 коммитится после R3.1: в контракте R3.4 есть поле `department_id` строки графика;
- R3.5 коммитится после R3.2: контракт ручек черновика и флаг `discard_draft`;
- R3.6 коммитится после R3.3: контракт `hire_order` и `orders/hire-candidates`;
- R3.7 (A) начинается, когда полоса B закончила R3.6. Это нужно, чтобы `STRUCTURE.md` описывал файлы, которые реально лежат в дереве (`HireOrderChoice.tsx`, `TimelineGrid.tsx` и т. д.). Коммит R3.7 — последним, после К-2;
- **К-1** — обе полосы закончили R3.1…R3.6. Контроллер делает полную проверку, затем коммиты R3.1…R3.6 по снимкам (G-«Точки контроллера»);
- **К-2** — браузер: спека §2.4 AC-19, §2.5 AC-38, §2.6 AC-20, запрос локали (§3 «Риски»). Начинается после коммитов R3.1…R3.6, когда `git status --porcelain` показывает только `API.md`, `STRUCTURE.md`, `CLAUDE.md` и `Plans.md` (`.superpowers/` — в `.gitignore` и в выводе не появляется).

**Файлы полосы A** (правка или создание; «run» — гоняется без правок):
- R3.1: `backend/apps/hr/services/hr_documents_service.py`, `backend/apps/hr/tests/test_vacation_schedule.py`, `backend/apps/hr/tests/test_hr_documents_visible.py` (новый); run — `apps/hr/tests/test_hr_documents.py`.
- R3.2: `backend/apps/hr/models.py`, `backend/apps/hr/migrations/0050_employee_draft.py` (новый), `backend/apps/hr/services/employee_draft_service.py` (новый), `backend/apps/hr/schemas.py`, `backend/apps/hr/views.py`, `backend/apps/hr/urls.py`, `backend/apps/hr/tests/test_employee_draft.py` (новый); run — `apps/hr/tests/test_employees_api.py`, `apps/hr/tests/test_department_file_links.py`, `apps/access/tests/test_gate.py`, `apps/core/tests/test_app_isolation.py`.
- R3.3: `backend/apps/hr/services/hire_order_service.py` (новый), `backend/apps/hr/approval_hooks.py`, `backend/apps/hr/schemas.py`, `backend/apps/hr/views.py`, `backend/apps/hr/urls.py`, `backend/apps/signoff/interface.py`, `backend/apps/hr/tests/test_hire_order.py` (новый), `backend/apps/signoff/tests/test_latest_process_states.py` (новый). Сюда же — чужие тесты `apps/hr/tests/*`, которые придётся поправить, потому что они закрепляют намеренно изменённое поведение `POST employees/` (спека §2.3 «Файлы»). Исполнитель называет их в отчёте поимённо, контроллер добавляет в коммит R3.3. **Нельзя** править тесты других задач волны — `test_vacation_schedule.py`, `test_hr_documents_visible.py` (R3.1), `test_employee_draft.py` (R3.2) — и `test_hr_documents.py` (run-only R3.1): правка ушла бы в чужой коммит. Нужна правка в них — стоп и вопрос контроллеру. Проверка — `sha256sum -c` по `exclusive.sha256` R3.1 и R3.2 (R3.3 Step 9а). Run — весь `apps/hr/tests/`, `apps/companies/tests/test_bpp_delegation.py`, `apps/signoff/tests/`, `apps/access/tests/test_gate.py`, `apps/core/tests/test_app_isolation.py`.
- R3.7: `API.md`, `STRUCTURE.md`, `CLAUDE.md`.

**Файлы полосы B:**
- R3.4: `frontend/src/components/gantt/TimelineGrid.tsx` (новый), `frontend/src/components/tasks/ResourceGantt.tsx`, `frontend/src/features/hr/hrDocs/VacationGantt.tsx` (новый), `frontend/src/features/hr/hrDocs/HrDocDialog.tsx`, `frontend/src/api/hrDocs.ts`, словари. Тесты: `frontend/src/components/tasks/__tests__/ResourceGanttGeometry.test.tsx` (новый, пишется первым), `frontend/src/components/gantt/__tests__/TimelineGrid.test.tsx` (новый), `frontend/src/features/hr/hrDocs/__tests__/VacationGantt.test.tsx` (новый), `frontend/src/features/hr/hrDocs/__tests__/HrDocDialogSchedule.test.tsx` (новый). Run — `src/components/tasks/__tests__/GanttScroll.test.tsx`, `src/features/hr/hrDocs/__tests__/HrDocsPage.test.tsx`, `src/features/hr/hrDocs/__tests__/RegistrationJournalPage.test.tsx`, сторож словаря и Т-2.
- R3.5: `frontend/src/components/hr/EmployeeFormDialog.tsx`, `frontend/src/components/hr/employeeWizard/steps.ts` (новый), `frontend/src/components/hr/employeeWizard/WizardProgress.tsx` (новый), `frontend/src/components/hr/employeeWizard/useEmployeeDraft.ts` (новый), `frontend/src/components/hr/employeeWizard/__tests__/helpers.ts` (новый), `frontend/src/api/hr.ts`, `frontend/src/types/hr.ts`, `frontend/src/pages/hr/HREmployees.tsx`, словари. Тесты: `frontend/src/components/hr/__tests__/EmployeeFormDialog.test.tsx`, `frontend/src/components/hr/employeeWizard/__tests__/steps.test.ts` (новый), `frontend/src/components/hr/employeeWizard/__tests__/useEmployeeDraft.test.tsx` (новый), `frontend/src/components/hr/__tests__/EmployeeWizard.test.tsx` (новый), `frontend/src/pages/hr/__tests__/HREmployeesDraft.test.tsx` (новый), `frontend/src/api/__tests__/hrWizardApi.test.ts` (новый). Run — `src/features/hr/recruitment/__tests__/RecruitmentCardBlocks.test.tsx`, `src/components/hr/__tests__/CardT2SectionDialog.test.tsx`, `src/components/hr/__tests__/EmployeeCardView.test.tsx`, `src/components/hr/__tests__/PositionSubstitutions.test.tsx`, `src/components/hr/OrgChart/__tests__/orgEdit.test.ts`, сторож словаря.
- R3.6: `frontend/src/components/hr/employeeWizard/HireOrderChoice.tsx` (новый), `frontend/src/components/hr/EmployeeFormDialog.tsx`, словари. Тесты: `frontend/src/components/hr/employeeWizard/__tests__/HireOrderChoice.test.tsx` (новый), `frontend/src/components/hr/__tests__/EmployeeWizardHireOrder.test.tsx` (новый). Run — `EmployeeFormDialog.test.tsx`, `EmployeeWizard.test.tsx`, `HREmployeesDraft.test.tsx`, `steps.test.ts`, `hrWizardApi.test.ts`, `RecruitmentCardBlocks.test.tsx`, `CardT2SectionDialog.test.tsx`, сторож словаря.
- словари (R3.4 → R3.5 → R3.6): `frontend/public/locales/ru/translation.json`, `frontend/public/locales/en/translation.json`.

Пересечений между полосами нет. Сверено по спискам:
- `hr_documents_service.py` — только A (R3.1). `api/hrDocs.ts` (тип строки графика) — только B (R3.4).
- `api/hr.ts`, `types/hr.ts` — только B (R3.5). Бэкенд-схемы — только A.
- Словари — только B. `API.md`, `STRUCTURE.md`, `CLAUDE.md` — только A (R3.7).

**Общие файлы внутри полосы — какой кусок чей.** Следующая задача начинает правку файла только после того, как предыдущая прошла свои проверки и сняла снимок (G-«Снимки»):

| Файл | Полоса | Первая задача (снимок) | Вторая задача |
|---|---|---|---|
| `apps/hr/views.py` | A | R3.2: необязательный `detail` у `_no_company_response` (по умолчанию прежний текст); диспетчер `employee_draft` и три гейтированные функции `_get_employee_draft` / `_put_employee_draft` / `_delete_employee_draft`; в `_create_employee` — `discard_draft` в `exclude` пересборки и удаление черновика внутри `atomic()` после `_apply_card_t2`; импорт `employee_draft_service` | R3.3: ручка `hire_order_candidates`; в `_create_employee` — `hire_order` в `exclude`, проверка прав на `hr.orders`, связь или создание приказа внутри `atomic()`, отправка после блока, ключ `hire_order` в ответе; импорт `hire_order_service` |
| `apps/hr/urls.py` | A | R3.2: `employees/draft` и `employees/draft/` рядом с `employees/me` (до `employees/<int:id>/`) | R3.3: `orders/hire-candidates` и `orders/hire-candidates/` перед циклом типов (`:524`) |
| `apps/hr/schemas.py` | A | R3.2: `EmployeeDraftForm`, `EmployeeDraftFinancial`, `EmployeeDraftPersonal`, `EmployeeDraftCardT2`, `EmployeeDraftIn` (все `extra="forbid"`); поле `discard_draft: bool = False` в `EmployeeCreateRequest` | R3.3: `HireOrderLink`, `HireOrderCreate`, `HireOrderChoice`; поле `hire_order: HireOrderChoice \| None = None` в `EmployeeCreateRequest` |
| словари ru/en | B | R3.4: `hr.docs.vacationGantt.*` | R3.5: `hr.pages.employees.wizard.*` (в т.ч. `wizard.errors.*` и `wizard.orderTitle.*`, отступление 7), `hr.pages.employees.draft.*` (снимок); R3.6: `hr.pages.employees.hireOrder.*` |
| `components/hr/EmployeeFormDialog.tsx` | B | R3.5: мастер создания, блоки полей как фрагменты, проверка шагов, черновик, «Свернуть», экран без права создания, удаление `console.debug` создания, сужение `console.warn` | R3.6: блок `HireOrderChoice` на шаге «Проверка», условие доступности «Создать», `hire_order` в теле, тост итога, разбор 409/403 |

Снимки снимаются: R3.2 — `views.py`, `urls.py`, `schemas.py`; R3.4 — оба словаря и полный вывод tsc (база R3.5, G-10); R3.5 — оба словаря и `EmployeeFormDialog.tsx`, плюс полный вывод tsc (база R3.6, G-10). Остальные файлы задач после неё никто не трогает, контроллер берёт их из рабочего дерева.

Контрольные суммы собственных файлов (`exclusive.sha256`) — проверка следующей задачи полосы, что она их не тронула:
- R3.1 — три файла задачи и run-only `test_hr_documents.py`; проверяет R3.3 (Step 9а) и контроллер в К-1;
- R3.2 — `models.py`, `0050_employee_draft.py`, `employee_draft_service.py`, `test_employee_draft.py`; проверяет R3.3 и контроллер;
- R3.5 — файлы задачи, кроме словарей и `EmployeeFormDialog.tsx`; проверяет R3.6 (Step 6) и контроллер.

Без этой проверки правка R3.3 в тесте R3.1 молча ушла бы в коммит R3.1: тот берёт свои файлы из дерева. При доработке задачи по И-1/И-2 её `exclusive.sha256` переснимается той же командой.

Служебные файлы волны (снимки, выводы tsc, контрольные суммы, скрипт и логи широкого прогона pytest R3.3) лежат **только** в `.superpowers/r3-snap/<задача>/` (каталог в `.gitignore:105`). В дереве репозитория вне этого каталога и в scratchpad исполнителя их нет: иначе `git status --porcelain` перестаёт совпадать с предусловием К-2, а лог рискует попасть в коммит.

---

## Global Constraints

Полный текст — спека §1 (G-1…G-19). Здесь — то, что исполнитель проверяет сам, и правила плана.

- **G-1 Вид.** `/bpp`, `/tender`, `/supplier`, `/signoff`, `/contracts` не меняются. Правятся только `/hr/*` и общий `components/tasks/ResourceGantt.tsx`. У последнего DOM и геометрия прежние, это закрепляет R3.4 AC-1. Kit (`components/ui/*`) не правится; ширина карточки графика задаётся через `cn` у `DialogContent` (спека §2.4 п.9).
- **G-2 Изоляция и гейт.** Межаппочный доступ — только через `apps.<x>.interface` (сторож `apps/core/tests/test_app_isolation.py`). Отправка приказа идёт через `apps.hr.services.approval_service.submit_for_approval`. Состояния процессов — через новую `signoff.interface.latest_process_states`, запросов к `ApprovalProcess` из `hr` нет. Новые ручки — под `api_view(module="hr", level=…)` с явным `level=` (сторож `apps/access/tests/test_gate.py`), в реестр самообслуживания не вносятся.
- **G-3 Персональные данные.** Данные черновика не попадают в `localStorage`, `sessionStorage` и консоль. Persisted-кэша react-query нет и не заводится. `console.debug` создания (`EmployeeFormDialog.tsx:470-474`) R3.5 удаляет. `console.warn` ошибки сохранения сужается до `(…, status, code)`. `console.debug` правки (`:437-442`) — вне объёма.
- **G-4 Миграция одна** — `hr/0050_employee_draft`, только `CreateModel`. Понадобилась другая — стоп и вопрос.
- **G-5** Новых метрик нет.
- **G-6 Подмены.** Только `htqweb/fallback.py::fallback(site, value, reason=…, expected=…, exc=…)`, `site` — литерал. В волне их ровно две: `hr.hire_order.submit_failed` (`expected=False`) и `hr.hire_order.process_states_unavailable` (`expected=True`). Третья — стоп и вопрос. Голого `except Exception` без `fallback` нет.
- **G-7 Тексты.** `t('ключ', 'русский текст по умолчанию')`, ключи — в `ru` и `en`. Словари правит только полоса B, строго по цепочке R3.4 → R3.5 → R3.6, каждая задача в своём пространстве ключей (таблица выше).
- **G-8** Сетка с колонками от брейкпоинта — с `grid-cols-1`. Окна на телефоне — нижний лист kit, своих классов позиционирования у `DialogContent` мастера нет.
- **G-9 Зависимости.** Новых npm-пакетов нет. Переключатель «Гант | Список» — кнопки с `aria-pressed` или `components/ui/toggle-group.tsx`. Пакетов Radix нет (сторож `RadixLayerStack.test.tsx` зелёный). Любая зависимость — стоп и вопрос.
- **G-10 tsc.** `cd frontend && npx tsc --noEmit -p tsconfig.app.json` (не `tsconfig.json`). База на `0dcea778` — **141 ошибка**. R3.0 перезамеряет её и сохраняет полный вывод в `.superpowers/r3-snap/R3.0/tsc.txt`. Сверка — **по полному числу ошибок**, а не по шаблону путей: `tsconfig.app.json` включает весь `src` (`"include": ["src"]`), поэтому шаблон пропустил бы новые тест-файлы задачи и ошибки у потребителей изменённых типов. Фронт правит только полоса B, и её задачи идут строго по очереди. Значит, рост полного числа в дереве — всегда вклад текущей задачи B. Полоса A файлов `frontend/` не трогает и на число не влияет. Команда:
  ```bash
  cd /c/Users/User/Desktop/HTQ-Web/frontend && npx tsc --noEmit -p tsconfig.app.json > ../.superpowers/r3-snap/<задача>/tsc.txt 2>&1; grep -c "error TS" ../.superpowers/r3-snap/<задача>/tsc.txt
  ```
  Число — **не больше, чем в базе предыдущей задачи**:
  - R3.4 — `.superpowers/r3-snap/R3.0/tsc.txt`;
  - R3.5 — `.superpowers/r3-snap/R3.4/tsc.txt`;
  - R3.6 — `.superpowers/r3-snap/R3.5/tsc.txt`.

  Это правило заменяет сверку по путям из спеки G-15 (отступление 6). Файл `tsc.txt` своей задачи, снятый этой командой последним шагом, — база следующей. Если число выросло, виновную строку ищут сравнением по файлам: `diff <(grep -o '^src/[^(]*' <база> | sort | uniq -c) <(grep -o '^src/[^(]*' <своё> | sort | uniq -c)`. Новые ошибки исправляются в файлах своей задачи.
- **G-11 pytest.** Только полоса A и контроллер: `cd backend && ../.venv/Scripts/python.exe -m pytest <файлы> -q`, Postgres `:55432` (`docker compose -f docker-compose.test-local.yml up -d db`; если Docker Desktop запускается, дождаться `docker info`). Два pytest одновременно не запускать. Замеры числа запросов — после прогревочного вызова (кэш `ServiceStatus` 5 с, `apps/users/tests/test_interface.py:124-132`). Потоковые тесты — `@pytest.mark.django_db(transaction=True)`, ожидания через `Event.wait(timeout=5)`, «ждёт блокировку» проверяется опросом `pg_stat_activity` (спека G-11). Каждый поток закрывает своё соединение. Прогон дольше 10 минут (весь `apps/hr/tests/` в R3.3) — отдельным скриптом `nohup bash <скрипт> > <лог> 2>&1 &` с ожиданием конца по логу, не фоновой командой инструмента (CLAUDE.md). Скрипт и логи — только `.superpowers/r3-snap/R3.3/wide.sh` и `.superpowers/r3-snap/R3.3/wide-<n>.log` (текст скрипта — R3.3 Step 9).
- **G-11а Повтор широкого прогона** (отступление 6). Широкий прогон (`apps/hr/tests/`, `apps/companies/tests/test_bpp_delegation.py`, `apps/signoff/tests/`) делается в R3.3 Step 9. **Любая правка файла `backend/` после этого шага** повторяет его тем же скриптом `wide.sh`, с новым логом `wide-<n+1>.log`. Это касается доработки R3.1–R3.3 после К-1 (правило исправлений И-2/И-3) и правки по ревью. Набор pytest контроллера в К-1 (сторожа и файлы волны) широкий прогон не заменяет: исправление `_create_employee` может сломать чужой `apps/hr/tests/*`, например `test_recruitment_sync.py`. Гоняет полоса A (pytest — только у неё и у контроллера), номер лога и итог — в отчёте.
- **G-12 Git.** Ветки, worktree, `git add/commit/stash/reset/checkout` — нельзя, коммитит контроллер. Сообщение коммита оканчивается строкой `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- **G-13 Известные падения vitest** — ровно то, что замерил R3.0 (список в его коммите и в строке R3.0). Любое другое падение — своё. Тесты Т-2 (`src/components/hr/__tests__/CardT2SectionDialog.test.tsx`, `src/components/hr/__tests__/EmployeeFormDialog.test.tsx`) исключены из CI (`frontend/ci-known-failures.txt`), поэтому все три задачи B гоняют их явно вместе со сторожем `src/lib/i18n/__tests__/translationKeys.test.ts`. Строки из `ci-known-failures.txt` не снимаются.
- **G-15 Проверки в общем дереве.** vitest — **поимённо по тест-файлам задачи** (списки ниже), не каталогом. tsc — по полному числу (G-10, отступление 6), eslint — по файлам задачи явной командой задачи. Полные tsc / vitest / eslint / `npm run build` / pytest сторожей — у контроллера в К-1. Коммит задачи контроллер собирает строго по её списку файлов, по снимкам общих файлов и с `Plans.md` (`git add <пути>`, не `-A`). Исполнитель `Plans.md` не правит, числа для него отдаёт в отчёте.
- **G-16 eslint.** Перед сдачей фронтовой задачи: `cd frontend && npx eslint -c eslint.ci.config.js <файлы задачи, включая тест-файлы>` — **0 ошибок**, новых предупреждений `react-hooks/*` нет. Новый хук-код — `useEmployeeDraft` и callback-ref сетки до раннего `return` (как `ResourceGantt.tsx:65-67`).
- **G-17 Таймеры.** `vi.useFakeTimers({ shouldAdvanceTime: true })` или `await vi.advanceTimersByTimeAsync(…)` (образец `src/features/bpp/bank/ReconResult.test.tsx:289`). Ответ react-query v5 приходит через `setTimeout(0)`, поэтому перед проверкой — `await vi.advanceTimersByTimeAsync(0)`. После теста — `vi.useRealTimers()`.
- **G-18 Сначала компания.** Новые ручки (`employees/draft`, `orders/hire-candidates`) первой строкой зовут `_no_company_response(request, detail="Доступно только на адресе компании")`, `api_view(body=…)` не объявляют. Тест — `CaptureQueriesContext` без SQL с `"hr_`.
- **G-19 Эффект создания** живёт во вьюхе `_create_employee` и `hire_order_service`, а не в `employee_service.create_employee`. Импорт из учёток, сиды и прямые вызовы сервиса приказов не заводят.
- **Контекст компании и роли в тестах бэкенда** (спека §2.2, §2.3). Образец — `apps/hr/tests/conftest.py::hr_admin_auth` (`:91-107`): фикстура `company_row` (`backend/conftest.py:167`), заголовок `HTTP_X_HTQ_COMPANY=company_row`, токен с `company_slug=company_row`. Роли — явными строками `RolePermission` через `apps/access/tests/helpers.py::grant` (`:69-79`). Под-узлы `hr` без своей строки наследуют предка (`resolve._nearest`), поэтому каждая своя роль проверяется тест-предусловием (`NodeAccess.has` / `access.flags_for`). Тела PUT черновика — `json.dumps(body, ensure_ascii=False).encode("utf-8")` с `content_type="application/json"`, кроме AC-11 (б).
- **Снимки (отступление 4).** Каталог — `.superpowers/r3-snap/<задача>/`, внутри — путь от корня репозитория. Снимок снимается **последним шагом задачи**, после зелёных проверок и до первой правки следующей:
  ```bash
  cd /c/Users/User/Desktop/HTQ-Web && T=R3.2 && for f in backend/apps/hr/views.py backend/apps/hr/urls.py backend/apps/hr/schemas.py; do mkdir -p ".superpowers/r3-snap/$T/$(dirname "$f")" && cp "$f" ".superpowers/r3-snap/$T/$f"; done
  ```
  **Правило исправлений (И-1…И-3, отступление 6).** Это одно правило для доработки задачи после её снимка — в полосе, в К-1 и после К-1. Тот же текст повторён в «К-1: падение».
  - **И-1. Задача ещё в полосе, следующая задача её общий файл не правила.** Исполнитель исправляет, гоняет тесты задачи заново, переснимает снимок (и `tsc.txt`, `exclusive.sha256`, если они у задачи есть).
  - **И-2. Задача без снимка в К-1, исправление — только в её кусках.** Задачи без снимка — R3.1, R3.3, R3.6: все их файлы контроллер берёт из рабочего дерева, у R3.3 и R3.6 — и последний кусок общего файла. Исправление лежит только в собственных файлах задачи, а в общем файле — только в её куске по таблице «Общие файлы внутри полосы». Тогда правка идёт до коммита задачи: тесты задачи заново, коммит задачи несёт исправление.
  - **И-3. Всё остальное.** Это дефект в задаче со снимком (R3.2, R3.4, R3.5) — в любом её файле, общем или нет. Сюда же — исправление, которое задевает кусок задачи со снимком, даже если найдено при проверке R3.3 или R3.6. Порядок такой:
    1. Контроллер **сначала** делает коммиты R3.1…R3.6 как есть: каждый — по снимку или из дерева, то есть то дерево, на котором прошли тесты задачи.
    2. До этих коммитов рабочее дерево по затронутым файлам не трогают, снимки не переснимают. Иначе правка молча попала бы в коммит R3.3 или R3.6, которые берут общий файл из дерева обычным `git add`.
    3. Только после этого исполнитель полосы правит, контроллер коммитит отдельный `fix(<область>): …` (файлы — из дерева, `Plans.md` не меняется).
    4. После этого — повтор К-1 полностью.

  После любой правки `backend/` по И-1…И-3 — повтор широкого прогона pytest (G-11а).

  Контроллер коммитит задачу так (Git Bash; `--path` применяет к снимку атрибуты настоящего пути — `* text=auto`, `core.autocrlf=true`):
  ```bash
  T=R3.2; S=.superpowers/r3-snap/$T
  git add <файлы задачи без общих> Plans.md
  for f in <общие файлы задачи>; do
    git update-index --add --cacheinfo "100644,$(git hash-object -w --path="$f" "$S/$f"),$f"
  done
  git diff --cached --name-only   # ровно список задачи + Plans.md
  git commit -F <файл сообщения>
  ```
  Последняя в цепочке задача (R3.3 для `views.py`/`urls.py`/`schemas.py`, R3.6 для словарей и `EmployeeFormDialog.tsx`) берёт файл из рабочего дерева обычным `git add`. Поэтому до её коммита в дереве не должно быть исправлений чужих кусков (И-3). После всех коммитов волны `git diff HEAD -- <общие файлы>` пуст, иначе — расхождение снимка и дерева, стоп.
- **Точки контроллера.** Их делает **контроллер**, не исполнитель. Шаги помечены «(контроллер)». Браузер — стенд `docker-compose.test-local.yml`, Chromium на Windows (`--project=chromium`).

  | Точка | Что | Когда | Предусловие | Статус |
  |---|---|---|---|---|
  | **К-1** | полные `npx tsc --noEmit -p tsconfig.app.json` (не больше базы R3.0 и не больше числа из `R3.6/tsc.txt`), `npx vitest run` (падения только из списка R3.0), `npx eslint . -c eslint.ci.config.js` (0 ошибок), `npm run build` (бюджет не превышен, числа — в строку R3.0); pytest сторожей и тестов волны (команда — в Task R3.7, «Перед коммитом задачи»); затем коммиты R3.1…R3.6 по порядку и по снимкам | обе полосы закончили R3.1…R3.6 и сдали отчёты; R3.7 может идти — её файлы проверок не меняют | полоса A не гоняет pytest; все снимки на месте: R3.1 — `exclusive.sha256`, R3.2 — 3 файла + `exclusive.sha256`, R3.4 — 2 + `tsc.txt`, R3.5 — 3 + `tsc.txt` + `exclusive.sha256`; `sha256sum -c` по трём `exclusive.sha256` — все `OK`; лог `wide-<n>.log` последнего широкого прогона R3.3 — зелёный и новее последней правки `backend/` | R3.1–R3.3 — `cc:完了` без хеша перед своим коммитом; R3.4–R3.6 — коммит со статусом `cc:WIP` (отступление 5) |
  | **К-2** | браузер: спека §2.4 AC-19, §2.5 AC-38, §2.6 AC-20; запрос локали из спеки §3 «Риски» на БД стенда (результат — в отчёт R3.7) | после коммитов R3.1…R3.6 (и `fix(…)` по И-3, если были), до коммита R3.7 | `git status --porcelain` — только `API.md`, `STRUCTURE.md`, `CLAUDE.md`, `Plans.md`; стенд пересобран, `migrate_companies` с `hr/0050` выполнен, `./scripts/bpp-e2e-seed.sh`; права, приказ на кандидата и график — по «Подготовка данных для К-2», маршрут `hr.personnel_order` — по «Маршрут для К-2» ниже | после прохождения — `cc:完了` у R3.4, R3.5, R3.6; хеши R3.0…R3.6 — в коммите R3.7 |

  **К-1: падение.** Новое падение или рост ошибок tsc — сверка по файлам (для tsc — `diff` из G-10). Виновная задача возвращается своей полосе. Исправление — **строго по правилу исправлений И-1…И-3** (G-«Снимки»), повторено здесь:
  - **И-1.** Задача ещё в полосе, следующая её общий файл не правила. Исправить, перегнать тесты задачи, переснять снимок.
  - **И-2.** Дефект в R3.1, R3.3 или R3.6, и исправление лежит только в собственных файлах задачи и в её куске общего файла. Исправить до коммита задачи, перегнать её тесты; коммит задачи несёт исправление.
  - **И-3.** Всё прочее: дефект в R3.2, R3.4 или R3.5 (в любом их файле) либо исправление задевает кусок задачи со снимком. Порядок:
    1. контроллер сначала коммитит R3.1…R3.6 как есть, по снимкам и из дерева;
    2. до этого рабочее дерево по затронутым файлам не трогается, снимки не переснимаются;
    3. затем — исправление и отдельный коммит `fix(<область>): …`;
    4. затем — повтор К-1 полностью.

  Правка `backend/` по любому из пунктов — повтор широкого прогона (G-11а).

  **Подготовка данных для К-2** (контроллер, после `./scripts/bpp-e2e-seed.sh`, до маршрута). Скрипт идемпотентен: повтор ничего не дублирует. Ошибка скрипта — стоп и вопрос владельцу, данные стенда руками в обход не правятся.
  ```bash
  docker exec -i htqweb-local-backend-web-1 python manage.py shell <<'PY'
  import datetime
  from django.contrib.auth import get_user_model
  from django.db.models import Count
  from django.utils import timezone
  from htqweb.tenancy.db import use_company
  from apps.companies import interface as companies
  from apps.hr.models import Employee, PersonnelOrder, Position, VacationSchedule, VacationScheduleLine
  u = get_user_model().objects.get(username="admin")
  print("rights:", u.is_superuser, companies.user_may_enter_company(u.pk, "hi-tech-group"))
  with use_company("hi-tech-group"):
      p = (Position.objects.filter(is_active=True, department__isnull=False, department__is_active=True)
           .select_related("department").order_by("pk").first())
      o, made = PersonnelOrder.objects.get_or_create(
          kind="hire", employee=None, candidate_name="Проверкин Кандидат",
          defaults={"position": p, "department": p.department, "effective_date": timezone.localdate()})
      print("order:", o.pk, made, o.approval_state, "|", o.department.name, "|", o.position.title)
      year = timezone.localdate().year
      s, _ = VacationSchedule.objects.get_or_create(year=year)
      print("schedule:", s.pk, year, s.approval_state)
      dep = (Employee.objects.filter(status="active", is_deleted=False).values("department")
             .annotate(n=Count("pk")).filter(n__gte=2).order_by("department").first())["department"]
      a, b = Employee.objects.filter(status="active", is_deleted=False, department=dep).order_by("pk")[:2]
      for e, f, t in ((a, (7, 1), (7, 14)), (b, (7, 10), (7, 23))):
          VacationScheduleLine.objects.get_or_create(schedule=s, employee=e, date_from=datetime.date(year, *f),
                                                     defaults={"date_to": datetime.date(year, *t)})
      print("overlap in department:", dep, a.pk, b.pk)
  PY
  ```
  Что проверить в выводе:
  - **права** — `rights: True True`: `admin` — суперпользователь с членством в `hi-tech-group` (его выдаёт `bpp-e2e-seed.sh`, `company_grant --user admin`). Тогда у него есть `hr.employees: create`, `hr.orders: view/edit` и секции Т-2. Иначе — стоп;
  - **приказ на кандидата** (§2.6 AC-20, вторая половина) — `order: <id> … draft | <отдел> | <должность>`. В мастере: фамилия «Проверкин», имя «Кандидат», отчество пустое, **ровно эти отдел и должность** — иначе пункт будет «другая должность или отдел». Связь проверяется в половине «с маршрутом»: связанный черновик уходит на согласование (§2.3 AC-12), тост «Карточка связана с приказом без номера, он на согласовании»;
  - **график** (§2.4 AC-19) — график текущего года, два активных сотрудника одного отдела с отпусками 01.07–14.07 и 10.07–23.07: пересечение 10–14 июля. Если `approval_state` графика не `draft`, клик по пустому месту проверяется на графике `year + 1` (тот же скрипт с `year = timezone.localdate().year + 1`), остальное — на текущем; в отчёт R3.7 — какой год где.

  **Маршрут для К-2** (спека §2.6 AC-20, обе половины; кадровой команды заведения маршрута нет — `apps/hr/management/commands/` её не содержит, `bpp_configure_routes` только для БЗО):
  1. **Половина «без маршрута» — первой.** Сначала проверить, что маршрута нет:
     ```bash
     docker exec -i htqweb-local-backend-web-1 python manage.py shell <<'PY'
     from htqweb.tenancy.db import use_company
     from apps.signoff.models import ApprovalRoute
     with use_company("hi-tech-group"):
         print(list(ApprovalRoute.objects.filter(subject_type="hr.personnel_order").values_list("pk", "name", "is_active")))
     PY
     ```
     Ожидается `[]`. Есть строки — сначала прогнать половину «с маршрутом», а «без маршрута» — после выключения маршрута в редакторе `/signoff` (`is_active=False`).
  2. **Половина «с маршрутом».** Маршрут заводится той же формой, что в тестах спеки §2.3 «Файлы»: один этап, вид `users`, кворум `any`. Согласующий — учётка, под которой контроллер входит на стенд в К-2 (по умолчанию `admin`). Флаг `forbid_self_approval` выключен по умолчанию, поэтому автор может быть согласующим своего приказа:
     ```bash
     docker exec -i htqweb-local-backend-web-1 python manage.py shell <<'PY'
     from django.contrib.auth import get_user_model
     from htqweb.tenancy.db import use_company
     from apps.signoff import interface as signoff
     uid = get_user_model().objects.get(username="admin").pk
     with use_company("hi-tech-group"):
         print(signoff.configure_route(subject_type="hr.personnel_order", name="Приказ о приёме (стенд, К-2)",
             stages=[{"order": 1, "name": "Кадровик", "quorum": "any", "approver_kind": "users", "user_ids": [uid]}]))
     PY
     ```
     Печатает id маршрута. `RouteConflict` — стоп и вопрос владельцу, маршрут руками в обход не заводится. Ожидание AC-20: тост об отправке, приказ «на согласовании» в «Кадровых приказах», задача в «Ждёт меня» у `admin`. Маршрут после К-2 остаётся на стенде, в отчёт R3.7 — его id.

  **К-2 не прошла.** Задача возвращается своей полосе. Коммиты R3.1…R3.6 к этому моменту сделаны, поэтому исправление всегда идёт по И-3, шаг 3: правка в файлах этой задачи, отдельный коммит `fix(<область>): …`. Затем — повтор К-1 по проверкам, которые задевает правка (для `backend/` — и широкий прогон, G-11а), повтор К-2 по той части, что падала, и `cc:完了`.

## Review Focus

Полный список — спека §4 (18 пунктов). Каждый закреплён тестом задачи, которой он принадлежит:

1. **Состояния приказа** (§4.1) — R3.3 `test_linking_existing_hire_order_creates_no_second`, `test_link_draft_submits`, `test_link_rework_not_submitted`, `test_linking_approved_hire_order_writes_history`, `test_relink_reapproval_one_history`, `test_candidates_states_filter`, `test_created_and_approved_in_start`.
2. **Гонка «связь ↔ утверждение»** (§4.2) — R3.3 `test_race_link_first`, `test_race_approve_first`, `test_link_and_history_lock_for_update`. На «старом коде» (`link` есть, `write_order_history` без `FOR UPDATE`) `test_race_link_first` падает на числе записей истории — R3.3 Step 7в собирает это дерево и фиксирует падение в отчёте до Step 7г.
3. **Неподходящий приказ и права** (§4.3) — R3.3 `test_link_unavailable_409`, `test_link_reader_403`, `test_link_mismatch_409`.
4. **Отправка** (§4.4) — R3.3 `test_create_employee_files_hire_order`, `test_no_route_draft`, `test_signoff_disabled`, `test_unexpected_submit_error_log_mode`, `test_submit_strict_raises_with_cause`, `test_error_after_process_commit_pending`, `test_known_engine_refusals_no_fallback`.
5. **Статус и тело** (§4.5) — R3.3 `test_terminated_no_order`, `test_hire_order_body_validation`, `test_failed_create_leaves_no_order`.
6. **Деньги** (§4.6) — R3.3 `test_salary_from_card`, `test_candidates_without_salary`; R3.6 AC-14.
7. **ФИО** (§4.7) — R3.3 `test_candidates_*`, `test_locale_precondition`, `test_candidates_registration_batched`.
8. **Черновик: чей и что** (§4.8) — R3.2 `test_employee_draft.py` целиком.
9. **Черновик: когда** (§4.9) — R3.5 `useEmployeeDraft.test.tsx`, `EmployeeWizard.test.tsx`, `HREmployeesDraft.test.tsx`; R3.2 `test_discard_draft_*`; R3.3 `test_discard_draft_rolled_back_on_link_refusal`.
10. **Утечки** (§4.10) — R3.5 AC-12, AC-28.
11. **Видимые шаги и права** (§4.11) — R3.5 `steps.test.ts`, `EmployeeWizard.test.tsx`.
12. **Выбор приказа** (§4.12) — R3.6 `HireOrderChoice.test.tsx`, `EmployeeWizardHireOrder.test.tsx`; помощники — R3.5 `steps.test.ts` (отступление 2).
13. **Правка не задета** (§4.13) — R3.5 AC-1, AC-29; R3.6 гоняет три тест-файла R3.5 без правок.
14. **Геометрия Ганта** (§4.14) — R3.4 `ResourceGanttGeometry.test.tsx` (написан до переноса), `TimelineGrid.test.tsx`.
15. **Пересечения и порядок** (§4.15) — R3.4 `VacationGantt.test.tsx`.
16. **Строки и подложка** (§4.16) — R3.4 `VacationGantt.test.tsx`, `HrDocDialogSchedule.test.tsx`.
17. **Параллельные правки и хуки** (§4.17) — G-15, G-16; R3.3 гоняет весь `apps/hr/tests/`.
18. **Регистрация связанного приказа** (§4.18) — R3.3 `test_link_fills_registration_snapshot`.
19. **План (не спека): полосы, куски, снимки.** Ни один файл не правится обеими полосами. Коммит каждой задачи — ровно её список; общие файлы — из снимка, снятого после её зелёных проверок. R3.6 не меняет ни строчки в `api/hr.ts`, `types/hr.ts`, `steps.ts`, `steps.test.ts` и трёх тест-файлах R3.5 (diff против снимка/дерева R3.5 пуст). R3.1 владеет `hr_documents_service.py` целиком; R3.3 не меняет файлов R3.1 и R3.2 (`sha256sum -c` их `exclusive.sha256`). Тексты чистых помощников — через `t` (отступление 7). После коммитов волны `git diff HEAD` по общим файлам пуст.

---

### Task R3.0: База и фаза R3 (контроллер)

**Lane:** контроллер. **Depends:** —. Спека, таблица Phase R3, строка R3.0.

- [ ] **Step 1: tsc.** `cd frontend && mkdir -p ../.superpowers/r3-snap/R3.0 && npx tsc --noEmit -p tsconfig.app.json > ../.superpowers/r3-snap/R3.0/tsc.txt 2>&1; grep -c "error TS" ../.superpowers/r3-snap/R3.0/tsc.txt` — ожидается 141. Полный вывод — база R3.4 (G-10; базы R3.5 и R3.6 — `tsc.txt` предыдущей задачи B).
- [ ] **Step 2: vitest.** `npx vitest run` целиком — поимённый список падающих тестов.
- [ ] **Step 3: eslint.** `npx eslint . -c eslint.ci.config.js` — 0 ошибок.
- [ ] **Step 4: сборка.** `npm run build` — проходит, бюджет не превышен. Записать `totalJS` и `totalAssets` из отчёта `scripts/check-bundle-size.mjs`.
- [ ] **Step 5: Commit** (отдельный, первый в волне; полосы стартуют после него): `Plans.md` (фаза R3 уже внесена планировщиком; контроллер дописывает числа базы в строку R3.0), `docs/plans/2026-12-01-review-fixes-wave3-spec.md`, `docs/plans/2026-12-01-review-fixes-wave3-plan.md`.
  ```
  docs(plans): волна 3 доработок по ревью — спека, план, фаза R3

  База: tsc <N> ошибок; vitest — падают: <список или «нет»>; eslint 0; build ok,
  totalJS <X> КБ, totalAssets <Y> КБ.

  Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
  ```

---

### Task R3.1: Отдел у строки графика отпусков и `visible()` (п.18, бэкенд) `[tdd:required]`

**Lane:** A (первая задача полосы). **Depends:** R3.0. Спека §2.1; обёртка `visible` — спека §2.3 п.1 (отступление 1).

**Files:**
- Modify: `backend/apps/hr/services/hr_documents_service.py`:
  - `line_out` (`:392-397`) — ключ `"department_id": line.employee.department_id`;
  - новая публичная `visible(spec: DocSpec, ctx: Ctx)` рядом с `_queryset` (`:593`), тело — `return _queryset(spec, ctx)`, с докстрингом «публичный вход для соседних сервисов `hr` (поиск приказов о приёме, волна 3)»;
  - `_employee_out` (`:104-115`) и `_queryset` не меняются.
- Modify test: `backend/apps/hr/tests/test_vacation_schedule.py` (дописать).
- Create test: `backend/apps/hr/tests/test_hr_documents_visible.py`.
- Run-only: `backend/apps/hr/tests/test_hr_documents.py`.

**Interfaces:**
- Строка графика в ответах `GET vacation-schedules/<id>` и `POST …/lines` — прежние ключи плюс `department_id: int`.
- `hr_documents_service.visible(spec: DocSpec, ctx: Ctx) -> QuerySet` — тот же набор и область, что `_queryset` (у `orders` — по отделу приказа), с прежними `select_related` из `spec.related`.

- [ ] **Step 1:** `docker info` проходит; `docker compose -f docker-compose.test-local.yml up -d db`.
- [ ] **Step 2: Тесты `test_vacation_schedule.py`** (фикстуры и помощники файла):
  - `test_schedule_line_carries_department_id` — в ответе `GET vacation-schedules/<id>` и `POST …/lines` у строки `department_id == employee.department_id` (AC-1);
  - `test_same_name_departments_distinct_ids` (AC-2). В одной схеме компании два отдела с одним `name` не завести: `Department.name` — `unique=True` (`models.py:79`). Поэтому тест проверяет само свойство на функции: два отдела в разных ветках (разные `path`), по сотруднику в каждом, по строке на каждого; строки читаются с `select_related("employee__department")`, обоим отделам **в памяти, без `save()`** присваивается `name = "Склад"`, затем `line_out(line)` по каждой → разные `department_id`, одинаковый `department_name == "Склад"`. Через HTTP тот же случай фронт закрепляет моками (R3.4 AC-6). Если исполнитель находит способ завести одноимённые отделы в одной схеме — стоп и вопрос: это значило бы, что ограничение `unique` снято, и вывод спеки о группировке по имени надо перепроверить;
  - `test_employee_out_keys_unchanged` — в ответе `GET bonuses/<id>`, `awards/<id>`, `reprimands/<id>` ключа `department_id` нет; `set(_employee_out(employee)) == {"employee_id", "employee_name", "personnel_number", "position_title", "department_name"}` и `set(_employee_out(None))` — тот же набор (AC-3).
- [ ] **Step 3: Тест `test_hr_documents_visible.py`:** `test_visible_matches_queryset_scope` — два приказа в двух соседних отделах; `Ctx(department_id=<отдел A>, sees_salary=False, edits_salary=False)` → `visible(SPECS["orders"], ctx)` отдаёт только приказ A и совпадает по id с `_queryset(...)`; `Ctx(department_id=None, …)` → оба.
- [ ] **Step 4: FAIL.** `cd backend && ../.venv/Scripts/python.exe -m pytest apps/hr/tests/test_vacation_schedule.py apps/hr/tests/test_hr_documents_visible.py -q`.
- [ ] **Step 5: Реализация** по Interfaces.
- [ ] **Step 6: PASS.** Команда Step 4 — зелёная; затем `../.venv/Scripts/python.exe -m pytest apps/hr/tests/test_hr_documents.py -q` — зелёный без правок (AC-3).
- [ ] **Step 6а: Контрольные суммы** (последний шаг задачи; проверка R3.3, что она эти файлы не тронула):
  ```bash
  cd /c/Users/User/Desktop/HTQ-Web && mkdir -p .superpowers/r3-snap/R3.1 && sha256sum backend/apps/hr/services/hr_documents_service.py backend/apps/hr/tests/test_vacation_schedule.py backend/apps/hr/tests/test_hr_documents_visible.py backend/apps/hr/tests/test_hr_documents.py > .superpowers/r3-snap/R3.1/exclusive.sha256
  ```
  (`test_hr_documents.py` — run-only, но в сумме: его тоже никто не правит.)
- [ ] **Step 7: Commit** (контроллер, в К-1; файлы задачи + `Plans.md` с `cc:完了` у R3.1 без хеша, отступление 5; снимков нет — у файлов задачи нет второго владельца; перед коммитом `sha256sum -c .superpowers/r3-snap/R3.1/exclusive.sha256` — все `OK`; исправления — по И-2, с пересъёмкой суммы):
  ```
  feat(hr): отдел у строки графика отпусков; публичная visible() кадровых документов

  Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
  ```

---

### Task R3.2: Черновик нового сотрудника и флаг `discard_draft` (п.16, бэкенд) `[tdd:required]`

**Lane:** A. **Depends:** R3.1. Спека §2.2, G-18.

**Files:**
- Modify: `backend/apps/hr/models.py` — `EmployeeDraft(HrBase)`: `user_id = IntegerField(unique=True)`, `step = PositiveSmallIntegerField(default=1)`, `data = JSONField(default=dict)` (спека §2.2 п.1).
- Create: `backend/apps/hr/migrations/0050_employee_draft.py` — `DJANGO_SETTINGS_MODULE=htqweb.settings.test ../.venv/Scripts/python.exe manage.py makemigrations hr --name employee_draft`, только `CreateModel`.
- Create: `backend/apps/hr/services/employee_draft_service.py`.
- Modify: `backend/apps/hr/schemas.py`, `backend/apps/hr/views.py`, `backend/apps/hr/urls.py` — куски R3.2 из таблицы «Общие файлы внутри полосы».
- Create test: `backend/apps/hr/tests/test_employee_draft.py`.
- Run-only: `apps/hr/tests/test_employees_api.py`, `apps/hr/tests/test_department_file_links.py`, `apps/access/tests/test_gate.py`, `apps/core/tests/test_app_isolation.py`.
- Снимок (последний шаг): `views.py`, `urls.py`, `schemas.py`; контрольные суммы — `models.py`, `0050`, `employee_draft_service.py`, `test_employee_draft.py`.

**Interfaces:**
- `schemas.EmployeeDraftIn` (`extra="forbid"` на всех уровнях):
  - `step: int` (1…7, канонический номер шага);
  - `data: EmployeeDraftData` с `form: EmployeeDraftForm` и `card_t2: EmployeeDraftCardT2 | None`;
  - `EmployeeDraftForm` — 13 необязательных полей `str | None` из белого списка спеки §2.2 п.4, ≤ 500 символов, `notes` ≤ 10000;
  - `EmployeeDraftCardT2` — `financial: EmployeeDraftFinancial | None`, `personal: EmployeeDraftPersonal | None`; поля секции — ровно поля `employee_card_t2_service._SECTIONS` этой секции, `str | None` ≤ 2000. Набор полей сверяется с `_SECTIONS` тестом, а не копией списка: `test_draft_sections_mirror_card_t2`.
- `EmployeeCreateRequest.discard_draft: bool = False`.
- `employee_draft_service`:
  - `allowed_sections(access: NodeAccess) -> set[str]` — секции, где `access.has("hr.card.<s>.view") and access.has("hr.card.<s>.edit")`;
  - `get_draft(user_id: int, access) -> dict | None` — `{"step", "data", "updated_at"}`, секции без права вырезаны из `data.card_t2`;
  - `save_draft(user_id: int, payload: EmployeeDraftIn, access) -> dict` — `update_or_create` по `user_id`, `data` заменяется целиком, секции без права молча отброшены;
  - `delete_draft(user_id: int) -> None` — идемпотентно;
  - `discard_for(user_id: int) -> None` — то же удаление, имя для вызова из `_create_employee`.
  - Содержимое черновика в лог не пишется.
- `views._no_company_response(request, *, detail: str = "Файлы отдела доступны только на адресе компании")` — текст волны 2 по умолчанию не меняется.
- Ручки `employees/draft` и `employees/draft/`: строгий диспетчер `employee_draft` по `request.method` на три функции `api_view(methods=(…,), module="hr", level="write")` **без `body=`**. Порядок в теле каждой:
  1. `_no_company_response(request, detail="Доступно только на адресе компании")`;
  2. `access = rbac.resolve(request)`; без `EMPLOYEES_CREATE` — 403 `{"detail": "Черновик сотрудника доступен тому, кто создаёт сотрудников"}`;
  3. только у PUT — `len(request.body) > 262144` → 422 «Черновик слишком большой», затем `EmployeeDraftIn.model_validate_json(request.body)`, ошибка → 422 `{"detail": validation_detail(exc)}`.

  GET → 200 `{"draft": … | null}`, PUT → 200 в той же форме, DELETE → 204.
- `_create_employee`: `EmployeeCreate.model_validate(data.model_dump(exclude={"card_t2", "discard_draft"}))`. При `data.discard_draft` — `employee_draft_service.discard_for(request.token.user_id)` внутри той же `transaction.atomic()`, после `_apply_card_t2`.

- [ ] **Step 1: Тесты `test_employee_draft.py`** — роли по спеке §2.2 «Роли» и G-«Контекст компании»:
  - «кадровик» — `hr-senior`;
  - «без создания» — `hr-middle`;
  - «кадровик без оклада» — своя роль с явной пустой строкой `hr.employees.salary` и `view`+`edit` на `hr.employees.passport`.

  Тесты:
  - `test_role_without_salary_precondition` — у «кадровика без оклада» `has("hr.card.financial.view") is False`, `has("hr.card.personal.edit") is True`, `has(EMPLOYEES_CREATE) is True`;
  - `test_get_without_draft_returns_null` (AC-1);
  - `test_put_then_get_roundtrip` — `step: 3`, `form: {last_name, email}`; GET отдаёт то же и `updated_at` (AC-2);
  - `test_put_replaces_data_single_row` — ключа из первого тела нет, `EmployeeDraft.objects.count() == 1` (AC-3);
  - `test_drafts_are_per_author` (AC-4);
  - `test_delete_is_idempotent` — 204, `null`, снова 204 (AC-5);
  - `test_without_create_right_403_all_methods` — `hr-middle`, три метода, строк нет (AC-6);
  - `test_put_drops_section_without_right` — `financial` нет ни в базе, ни в ответе, `personal.inn` есть (AC-7);
  - `test_get_hides_section_without_right` — строка в базе с обеими секциями: «без оклада» получает только `personal`, `hr-senior` — обе (AC-8);
  - `test_validation_422` (параметризован) — `step` 0 и 8, неизвестный ключ `form`, неизвестная секция, неизвестное поле секции, поле `form` в 501 символ, значение секции в 2001 (AC-9);
  - `test_draft_sections_mirror_card_t2` — поля `EmployeeDraftFinancial`/`EmployeeDraftPersonal` == поля `_SECTIONS` (план, к AC-9);
  - `test_body_over_256k_rejected_before_parse` — `notes` из 300000 латинских букв → 422 «Черновик слишком большой», строк нет (AC-10);
  - `test_body_at_schema_limit_utf8_passes` — все 13 полей `form` и 18 полей секций до пределов символом «𝄞», `ensure_ascii=False` → 200, `200000 < len(body) < 262144` (AC-11 а);
  - `test_escaped_body_over_limit_422` — «€» и `json.dumps` по умолчанию → 422, строк нет (AC-11 б);
  - `test_no_company_403_without_hr_sql` — суперпользователь без заголовка, три метода → 403 `company_required`, в `CaptureQueriesContext` нет `"hr_` (AC-12);
  - `test_no_company_invalid_json_still_403` (AC-13);
  - `test_without_jwt_401` (AC-14);
  - `test_migration_0050_only_create_model` — `call_command("makemigrations", "hr", "--check", "--dry-run")` без `SystemExit`; операции `0050` — только `CreateModel` (AC-15);
  - `test_discard_draft_deletes_own_only` — `POST employees/` с `discard_draft: true` → 201, черновика автора нет, черновик другого автора на месте (AC-17);
  - `test_discard_draft_kept_on_conflict` — занятая почта → 409, черновик остался (AC-17);
  - `test_without_flag_draft_kept` (AC-17);
  - `test_discard_draft_invalid_value_422` — `"maybe"` → 422, карточки нет (AC-17).
- [ ] **Step 2: FAIL.** `cd backend && ../.venv/Scripts/python.exe -m pytest apps/hr/tests/test_employee_draft.py -q`.
- [ ] **Step 3: Модель и миграция.** `EmployeeDraft`, затем `makemigrations hr --name employee_draft`; проверить, что в `0050` только `CreateModel`.
- [ ] **Step 4: Схемы, сервис, вьюхи, пути** по Interfaces.
- [ ] **Step 5: PASS.** Команда Step 2 — зелёная. Затем отдельным запуском: `../.venv/Scripts/python.exe -m pytest apps/hr/tests/test_employees_api.py apps/hr/tests/test_department_file_links.py apps/access/tests/test_gate.py apps/core/tests/test_app_isolation.py -q` — зелёные без правок (AC-16). `DJANGO_SETTINGS_MODULE=htqweb.settings.test ../.venv/Scripts/python.exe manage.py makemigrations --check --dry-run` — «No changes detected».
- [ ] **Step 6: Снимок** `views.py`, `urls.py`, `schemas.py` в `.superpowers/r3-snap/R3.2/` (G-«Снимки»), затем контрольные суммы собственных файлов:
  ```bash
  cd /c/Users/User/Desktop/HTQ-Web && sha256sum backend/apps/hr/models.py backend/apps/hr/migrations/0050_employee_draft.py backend/apps/hr/services/employee_draft_service.py backend/apps/hr/tests/test_employee_draft.py > .superpowers/r3-snap/R3.2/exclusive.sha256
  ```
- [ ] **Step 7: Commit** (контроллер, в К-1; `models.py`, `0050`, `employee_draft_service.py`, `test_employee_draft.py` — из дерева, перед этим `sha256sum -c .superpowers/r3-snap/R3.2/exclusive.sha256` — все `OK`; `views.py`, `urls.py`, `schemas.py` — из снимка R3.2; + `Plans.md` с `cc:完了` у R3.2 без хеша; исправления после снимка — по И-1/И-3):
  ```
  feat(hr): черновик нового сотрудника — EmployeeDraft, employees/draft, discard_draft

  Миграция hr/0050 (expand, на бою — migrate_companies). Секции Т-2 —
  только при view+edit их узла; предел тела 256 КиБ сырых байт.

  Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
  ```

---

### Task R3.3: Приказ о приёме при создании карточки (п.17, бэкенд) `[tdd:required]`

**Lane:** A. **Depends:** R3.2 (общие `views.py`, `urls.py`, `schemas.py` — правка поверх снимка R3.2), R3.1 (`visible`). Спека §2.3, G-19.

**Files:**
- Create: `backend/apps/hr/services/hire_order_service.py` — `find_candidates`, `link`, `create_for`, `submit`, `_withdrawn_ids`, исключения `HireOrderError` (база), `HireOrderUnavailable`, `HireOrderMismatch`, `LinkResult`.
- Modify: `backend/apps/hr/approval_hooks.py` — публичная `write_order_history(order_id) -> bool`, `_personnel_order_on_approved` её зовёт; `SUBJECT_SPECS` не меняется.
- Modify: `backend/apps/signoff/interface.py` — функция `latest_process_states` рядом с `get_process_for` (`:264`) **и** строка `"latest_process_states"` в явном `__all__` (`:59`, рядом с `"get_process_for"` на `:93`; спека §2.3 п.12).
- Modify: `backend/apps/hr/schemas.py`, `backend/apps/hr/views.py`, `backend/apps/hr/urls.py` — куски R3.3 из таблицы «Общие файлы внутри полосы».
- Create tests: `backend/apps/hr/tests/test_hire_order.py`, `backend/apps/signoff/tests/test_latest_process_states.py`.
- Возможны правки чужих тестов `apps/hr/tests/*`, закрепляющих прежнее поведение `POST employees/` (например, число `PersonnelOrder`). Правка — только после сверки со спекой, каждая — строкой в отчёте с путём (спека §2.3 «Файлы»). **Запрещены** правки `test_vacation_schedule.py`, `test_hr_documents_visible.py`, `test_hr_documents.py` (R3.1) и `test_employee_draft.py` (R3.2): их коммит — у другой задачи. Нужна правка — стоп и вопрос контроллеру (Step 9а проверяет суммами).
- Run-only: весь `apps/hr/tests/` (в т.ч. `test_employee_draft.py` R3.2 и `test_approval_subjects.py::test_only_the_personnel_order_has_an_automatic_effect`), `apps/companies/tests/test_bpp_delegation.py`, `apps/signoff/tests/`, `apps/access/tests/test_gate.py`, `apps/core/tests/test_app_isolation.py`.
- Не трогать: `hr_documents_service.py` (`visible` — из R3.1), `employee_service.create_employee`, `employee_prefill_service`, движок `signoff` (`services/engine.py`).

**Interfaces:**
- `signoff.interface.latest_process_states(subject_type: str, subject_ids) -> dict[str, str]`, имя внесено в `__all__`:
  - первая строка — `require_service("signoff")`;
  - пустой вход — `{}` без SQL;
  - иначе один запрос `ApprovalProcess…filter(subject_type=…, subject_id__in=[registry.storage_key(subject_type, i) …]).order_by("subject_id", "-created_at", "-id").distinct("subject_id")`;
  - ключ — каноническая строка `subject_id`, значение — `state` последнего процесса.
- `schemas`: `HireOrderLink {link_id: int}`, `HireOrderCreate {create: Literal[True]}` (обе `extra="forbid"`), `HireOrderChoice = HireOrderLink | HireOrderCreate`; `EmployeeCreateRequest.hire_order: HireOrderChoice | None = None` (`None` ≡ создание). `{}`, оба ключа, `{create: false}`, лишний ключ → 422.
- `hire_order_service.find_candidates(ctx, *, last_name, first_name, middle_name, can_link: bool) -> list[dict]`. Порядок шагов строго по спеке §2.3 п.1 «Контракт вызова»:
  1. SQL-отбор `visible(SPECS["orders"], ctx)` с регулярным выражением по началу строки, `-created_at, -id`, до 200 строк;
  2. сравнение по словам в Python (`norm`, `words`);
  3. отсев отозванных: `latest_process_states` один раз и только с id черновиков из шага 2. При `ServiceDisabled` — `fallback("hr.hire_order.process_states_unavailable", {}, …, expected=True)`;
  4. срез до 20;
  5. `reg_svc.live_map("orders", ids)` + один `journal_settings()`.

  Пустые фамилия или имя, пустой итог шага 4 — без лишних запросов. Строка — ключи спеки §2.3 п.1, без `salary`.
- **Исключения связи** — своя иерархия, не `ValueError`, не `PermissionError` и не `ApiError`/`DocError`:
  ```python
  class HireOrderError(Exception):
      status = 409
      code = ""
      def __init__(self, detail: str):
          super().__init__(detail)
          self.detail = detail

  class HireOrderUnavailable(HireOrderError):
      code = "hire_order_unavailable"

  class HireOrderMismatch(HireOrderError):
      code = "hire_order_mismatch"
  ```
  Почему так. Вокруг `atomic()` в `_create_employee` стоят широкие `except PermissionError → 403` и `except ValueError → 422` (`views.py:1121-1124`). Наследник `ValueError` превратил бы 409 в 422. Наследник `ApiError` отвечал бы своим статусом мимо ветки вьюхи, и код ошибки потерялся бы. Обработчик во вьюхе — **первым** в цепочке `except` у `atomic()`, до веток `emp_svc.*`, `prefill_svc.*`, `PermissionError` и `ValueError`: `except hire_order_svc.HireOrderError as exc: return JsonResponse({"detail": exc.detail, "code": exc.code}, status=exc.status)` (`json_error` поля `code` не умеет, `htqweb/http.py:39`). Исключение, вылетевшее из `atomic()`, откатывает и карточку, и удаление черновика — это и проверяют AC-16, AC-18, AC-28. `DocError` из `hr_documents_service.get` `link` ловит сам и поднимает `HireOrderUnavailable`: наружу `DocError` не выходит. Сторож: `test_hire_order_errors_hierarchy` — `issubclass(HireOrderUnavailable, HireOrderError)` и `HireOrderMismatch` тоже; `not issubclass(HireOrderError, (ValueError, PermissionError, ApiError))`.
- `hire_order_service.link(order_id: int, employee: Employee, ctx) -> LinkResult(order, history_written: bool, needs_submit: bool)`:
  - `hr_documents_service.get(SPECS["orders"], order_id, ctx, lock=True)` (`DocError` → `HireOrderUnavailable`);
  - проверки `hire`, без сотрудника, не `rejected`, не отозван → иначе `HireOrderUnavailable`; отдел и должность → `HireOrderMismatch`;
  - `order.save(update_fields=["employee", "updated_at"])` мимо `assert_editable`;
  - снимок `DocRegistration.objects.filter(doc="orders", object_id=order.pk, employee__isnull=True).update(employee_id=employee.pk)`;
  - `approved` → `write_order_history`; `needs_submit` — только у неотозванного `draft`;
  - права не проверяет (это делает вьюха).
- `hire_order_service.create_for(employee) -> PersonnelOrder` — поля спеки §2.3 п.5, оклад — `EmployeeCard.salary` после `_apply_card_t2`, иначе `0`.
- `hire_order_service.submit(order_id: int, *, actor_id: int) -> dict | None` — `error` или `None`:
  - вызывает `approval_service.submit_for_approval("hr.personnel_order", …)`;
  - `RouteNotConfigured`/`RouteUnusable`/`ServiceDisabled`/`AlreadyInApproval`/`SubjectLocked` → код спеки §2.3 п.8 без `fallback`;
  - прочее → `fallback("hr.hire_order.submit_failed", None, reason=…, exc=exc, order_id=order_id)` (`expected=False`) и `submit_failed`.
- `approval_hooks.write_order_history(order_id: int) -> bool` — итог: первой строкой `PersonnelOrder.objects.select_for_update(of=("self",)).filter(pk=order_id).first()`, дальше — прежнее тело `_personnel_order_on_approved` (`:165-202`). Контракт: только внутри открытой транзакции (докстринг). Блокировка ставится **отдельным шагом** после наблюдаемого падения гонки (Step 7а → 7в → 7г).
- Вьюха `hire_order_candidates`: `api_view(methods=("GET",), module="hr", level="read")`, первой строкой `_no_company_response(…)`; без `view` на `hr.orders` → 200 `{"items": []}` без запросов к приказам; `can_link` — `edit` на `hr.orders`.
- `_create_employee` (поверх куска R3.2):
  - пересборка без `card_t2`, `discard_draft`, `hire_order`;
  - статус `terminated` → приказа нет, `link_id` не проверяется;
  - `link_id`: нет `view` → 409 `hire_order_unavailable`; `view` без `edit` → 403 `hire_order_forbidden` (обе проверки — до `atomic()`, ответ `JsonResponse` с `code`); затем `link` внутри `atomic()`, `HireOrderError` → 409 (`hire_order_unavailable` / `hire_order_mismatch`) первой веткой `except`, с откатом, в т.ч. удаления черновика;
  - иначе `create_for` внутри `atomic()`;
  - после блока — `submit` при созданном или `needs_submit`;
  - ответ 201 `{**serialize_employee(employee), "hire_order": …}`, где `state`, `history_written`, `registration` перечитаны из базы после попытки отправки, а `error` есть только при `state != "pending"` (спека §2.3 п.8).

- [ ] **Step 1: `test_latest_process_states.py`:** `test_latest_wins` (`cancelled`, затем `pending` → `pending`), `test_single_cancelled`, `test_without_processes_absent`, `test_empty_input_no_sql`, `test_three_objects_one_sql`, `test_signoff_disabled_raises` (AC-31), `test_exported_in_all` — `"latest_process_states" in signoff.interface.__all__` (план, к спеке §2.3 п.12).
- [ ] **Step 2: `test_hire_order.py` — создание и отправка.** Маршрут — `signoff.interface.configure_route(subject_type="hr.personnel_order", …)`, утверждение — `decide_many`, отзыв — `cancel_process` (спека §2.3 «Файлы»). Роли: «держатель приказов» — `hr-senior`; «читатель приказов» — своя роль с предусловием `test_reader_role_precondition`. Тесты:
  - `test_create_employee_files_hire_order` (AC-1);
  - `test_no_route_draft` (AC-2);
  - `test_signoff_disabled` (AC-3);
  - `test_unexpected_submit_error_log_mode` — через HTTP, `fallback_log_mode` (AC-4 а);
  - `test_submit_strict_raises_with_cause` — прямой вызов `hire_order_service.submit` при `FALLBACK_MODE=strict` → `FallbackNotAllowed`, `__cause__` — подменённый `RuntimeError` (AC-4 б);
  - `test_error_after_process_commit_pending` (AC-5);
  - `test_known_engine_refusals_no_fallback` (параметризован `AlreadyInApproval`, `SubjectLocked`) (AC-6);
  - `test_salary_from_card` (AC-7);
  - `test_terminated_no_order` (AC-8);
  - `test_hire_order_body_validation` (параметризован, AC-9);
  - `test_failed_create_leaves_no_order` (AC-10);
  - `test_bulk_import_and_service_create_no_order` (AC-30);
  - `test_created_and_approved_in_start` — `skip_unmatched_groups`, условие `kind in ["dismiss"]` → `state: approved`, `history_written: true`, без `error`, одна запись истории; то же у связанного черновика (AC-35).
- [ ] **Step 3: `test_hire_order.py` — связь:**
  - `test_linking_existing_hire_order_creates_no_second` (AC-11);
  - `test_link_draft_submits` — с маршрутом и без (AC-12);
  - `test_link_rework_not_submitted` (AC-13);
  - `test_linking_approved_hire_order_writes_history` (AC-14);
  - `test_relink_reapproval_one_history` (AC-15);
  - `test_link_unavailable_409` (параметризован: `rejected`, отозванный, `dismiss`, с сотрудником, несуществующий, чужой отдел при области «отдел», без `view`) (AC-16);
  - `test_link_reader_403` (AC-17);
  - `test_link_mismatch_409` (AC-18);
  - `test_hire_order_errors_hierarchy` — иерархия исключений из Interfaces (план, к AC-16/AC-18: 409 не превращается в 422 широкой веткой `ValueError`);
  - `test_discard_draft_rolled_back_on_link_refusal` — 409 `hire_order_mismatch` и 403 `hire_order_forbidden` → черновик остался; подходящий `link_id` → 201, черновика нет (AC-28);
  - `test_write_order_history_direct` (`@pytest.mark.django_db`, не `transaction=True`) — без сотрудника `False` и ничего не пишет, с сотрудником `True` (AC-29);
  - `test_link_fills_registration_snapshot` — живая и аннулированная регистрации приказа получают `employee_id`, регистрация премии с тем же `object_id` не тронута, `title` прежний; журнал и `registration-journal.xlsx` показывают ФИО и табельный номер; то же у `rework`; предусловие — `update(...)` этого приказа → 409 (AC-34).
- [ ] **Step 4: `test_hire_order.py` — гонка** (`@pytest.mark.django_db(transaction=True)`, без ролей `access`, `ctx` собирается напрямую, `pid` каждого потока, опрос `pg_stat_activity`, `finally` ставит оба события, G-11):
  - `test_link_and_history_lock_for_update` — в SQL связи и `write_order_history` есть `FOR UPDATE OF "hr_personnelorder"` (AC-19 а);
  - `test_race_link_first` (AC-19 б);
  - `test_race_approve_first` (AC-19 в).
- [ ] **Step 5: `test_hire_order.py` — поиск:**
  - `test_locale_precondition` — `Lower` и `[[:alpha:]]` через столбец, сообщение падения — текст спеки AC-33;
  - `test_candidates_states_filter` (AC-20);
  - `test_candidates_without_middle_name` (AC-21);
  - `test_candidates_yo_equals_e` (AC-22);
  - `test_candidates_empty_names_no_sql`, `test_candidates_limit_and_order`, `test_candidates_equal_created_at_by_id`, `test_candidates_short_surname_regex` — `created_at` проставлен явно через `update`, в SQL есть `~`, «  Ли\tАн» принят, «-Ли Ан» отвергнут (AC-23);
  - `test_candidates_scope_and_can_link` (AC-24);
  - `test_candidates_without_salary` (AC-25);
  - `test_candidates_no_company_and_no_jwt` (AC-26);
  - `test_candidates_signoff_disabled_fallback` (AC-27);
  - `test_candidates_registration_batched` — фикстуры (а), (б), (в) по составу спеки AC-32; (а) и (б) — одинаковое число SQL, по одному к `hr_docregistration` и `signoff_approvalprocess`; (в) — на один меньше.
- [ ] **Step 6: FAIL.** `cd backend && ../.venv/Scripts/python.exe -m pytest apps/signoff/tests/test_latest_process_states.py apps/hr/tests/test_hire_order.py -q` — красные (модуля `hire_order_service` ещё нет, падения на импорте — ожидаемы на этом шаге). Это ещё **не** проверка гонки: «старый код» спеки AC-19 (б) — дерево, где `link` уже есть, а `write_order_history` ещё без блокировки. Его собирают шаги 7а–7в.
- [ ] **Step 7а: `latest_process_states` и рефакторинг без блокировки.**
  - `signoff.interface.latest_process_states` и строка в `__all__` — по Interfaces;
  - в `approval_hooks.py` тело `_personnel_order_on_approved` (`:165-202`) выносится в публичную `write_order_history(order_id) -> bool` **без** `select_for_update`: первая строка пока `PersonnelOrder.objects.filter(pk=order_id).first()`, поведение прежнее; колбэк зовёт её.

  `../.venv/Scripts/python.exe -m pytest apps/signoff/tests/test_latest_process_states.py apps/hr/tests/test_approval_subjects.py -q` — зелёные: рефакторинг поведения не меняет.
- [ ] **Step 7б: `link`.** В `hire_order_service.py` — исключения, `LinkResult`, `_withdrawn_ids`, `link` по Interfaces (с `get(..., lock=True)`: связь запирает приказ, как требует спека AC-19 (а)). `create_for`, `submit`, `find_candidates` ещё не пишутся.
- [ ] **Step 7в: Наблюдаемое падение гонки на «старом коде» (TDD, спека AC-19 б).**
  ```bash
  cd /c/Users/User/Desktop/HTQ-Web/backend && ../.venv/Scripts/python.exe -m pytest "apps/hr/tests/test_hire_order.py::test_race_link_first" "apps/hr/tests/test_hire_order.py::test_link_and_history_lock_for_update" -q
  ```
  Ожидается:
  - `test_race_link_first` — **FAILED на утверждении числа записей** `PersonnelHistory` (0 вместо 1): колбэк прочитал приказ без блокировки, увидел `employee_id=None` и вышел, а B ждал на `UPDATE` в `_set_subject_state`;
  - `test_link_and_history_lock_for_update` — FAILED на части `write_order_history` (в её SQL нет `FOR UPDATE`), часть связи проходит.

  Чтобы файл собрался на этом дереве, `test_hire_order.py` на уровне модуля импортирует только модули (`from apps.hr.services import hire_order_service`, `approval_hooks`, `hr_documents_service`), модели и фикстуры, а не имена из ещё не написанных функций и схем. Строку падения обоих тестов (`assert 0 == 1` или текст сообщения теста) исполнитель кладёт в отчёт. Тест прошёл, упал по таймауту `Event.wait`, на импорте или иначе — **стоп и сообщение контроллеру**: значит, тест не воспроизводит гонку, и `FOR UPDATE` ничего не доказывает. `select_for_update` до этого шага не ставится.
- [ ] **Step 7г: Блокировка.** Первая строка `write_order_history` — `PersonnelOrder.objects.select_for_update(of=("self",)).filter(pk=order_id).first()`, докстринг «только внутри открытой транзакции». Команда Step 7в — обе **PASS**; затем `test_race_approve_first` и `test_write_order_history_direct` — PASS.
- [ ] **Step 7д: Остальная реализация** по Interfaces: `create_for`, `submit`, `find_candidates` → схемы (кусок R3.3) → вьюха `hire_order_candidates` и `_create_employee` (обработчик `HireOrderError` — первой веткой `except`) → пути.
- [ ] **Step 8: PASS по файлам.** Команда Step 6 — зелёная; затем `../.venv/Scripts/python.exe -m pytest apps/hr/tests/test_employee_draft.py apps/hr/tests/test_approval_subjects.py apps/access/tests/test_gate.py apps/core/tests/test_app_isolation.py -q` — зелёные без правок.
- [ ] **Step 9: Широкий прогон** (дольше 10 минут — отдельным скриптом, G-11; скрипт и лог — только в `.superpowers/r3-snap/R3.3/`, это служебные файлы волны). Скрипт пишется один раз и переиспользуется при каждом повторе (G-11а):
  ```bash
  mkdir -p /c/Users/User/Desktop/HTQ-Web/.superpowers/r3-snap/R3.3
  cat > /c/Users/User/Desktop/HTQ-Web/.superpowers/r3-snap/R3.3/wide.sh <<'SH'
  cd /c/Users/User/Desktop/HTQ-Web/backend || { echo "EXIT=cd-failed"; exit 2; }
  ../.venv/Scripts/python.exe -m pytest apps/hr/tests/ apps/companies/tests/test_bpp_delegation.py apps/signoff/tests/ -q
  echo "EXIT=$?"
  SH
  cd /c/Users/User/Desktop/HTQ-Web && nohup bash .superpowers/r3-snap/R3.3/wide.sh > .superpowers/r3-snap/R3.3/wide-1.log 2>&1 &
  ```
  Каждая ветка скрипта, включая неудачный `cd`, пишет строку `EXIT=…`, поэтому ожидание не висит до таймаута. Конец ждать инструментом `Monitor` с условием `grep -q '^EXIT=' .superpowers/r3-snap/R3.3/wide-1.log`, без `sleep` и без второго pytest рядом. Ожидается `EXIT=0`; `EXIT=cd-failed` или любое другое значение — разбор лога. Если падает чужой тест — сверка со спекой. Если он закрепляет намеренно изменённое поведение `POST employees/` → правка теста и строка в отчёте с путём. Иначе — правка кода. После любой правки — повтор скриптом с логом `wide-2.log` и т. д. В отчёте — имя последнего лога и его итоговая строка. `makemigrations --check --dry-run` — «No changes detected». После `git status --porcelain` вне `.superpowers/` нет ни скрипта, ни лога.
- [ ] **Step 9а: Файлы R3.1 и R3.2 не тронуты.**
  ```bash
  cd /c/Users/User/Desktop/HTQ-Web && sha256sum -c .superpowers/r3-snap/R3.1/exclusive.sha256 .superpowers/r3-snap/R3.2/exclusive.sha256
  ```
  Все `OK`. Строка `FAILED` — R3.3 тронула файл другой задачи: правку откатить, вопрос контроллеру (правка теста R3.1/R3.2 — только по И-3, после коммитов).
- [ ] **Step 10: Commit** (контроллер, в К-1; файлы задачи и названные в отчёте чужие тесты — из дерева; `views.py`, `urls.py`, `schemas.py` — из дерева, поверх закоммиченного снимка R3.2; + `Plans.md` с `cc:完了` у R3.3 без хеша; исправления — по И-2, в кусках R3.2 — только по И-3):
  ```
  feat(hr): приказ о приёме при создании карточки — автоприказ, связь, hire-candidates

  write_order_history под FOR UPDATE (гонка связи и утверждения),
  signoff.interface.latest_process_states, снимок сотрудника в регистрации
  связанного приказа.

  Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
  ```

---

### Task R3.4: График отпусков на диаграмме Ганта (п.18) `[tdd:required]`

**Lane:** B (голова цепочки B). **Depends:** R3.0 (старт — с начала волны, отступление 3). Коммит — в К-1 после коммита R3.3, то есть после R3.1 с полем `department_id`. Спека §2.4.

**Files:**
- Create: `frontend/src/components/gantt/TimelineGrid.tsx` — `buildTimeline`, `spanPercent`, компонент `TimelineGrid`.
- Modify: `frontend/src/components/tasks/ResourceGantt.tsx` — модель шкалы и отрезки через `buildTimeline`/`spanPercent`, разметка — через `TimelineGrid`, вид прежний.
- Create: `frontend/src/features/hr/hrDocs/VacationGantt.tsx`.
- Modify: `frontend/src/features/hr/hrDocs/HrDocDialog.tsx`:
  - `ScheduleLines` получает `staff: Employee[]` и переключатель «Гант | Список»;
  - `onAddAt` заполняет строку добавления и переводит фокус на «Добавить»;
  - `DialogContent` у графика — `max-w-5xl` через `cn`.
- Modify: `frontend/src/api/hrDocs.ts` — `ScheduleLine.department_id: number | null`.
- Modify: словари — `hr.docs.vacationGantt.*`.
- Tests: `components/tasks/__tests__/ResourceGanttGeometry.test.tsx` (новый, **первым**), `components/gantt/__tests__/TimelineGrid.test.tsx`, `features/hr/hrDocs/__tests__/VacationGantt.test.tsx`, `features/hr/hrDocs/__tests__/HrDocDialogSchedule.test.tsx` (все новые).
- Run-only: `src/components/tasks/__tests__/GanttScroll.test.tsx`, `src/features/hr/hrDocs/__tests__/HrDocsPage.test.tsx`, `src/features/hr/hrDocs/__tests__/RegistrationJournalPage.test.tsx`, `src/lib/i18n/__tests__/translationKeys.test.ts`, `src/components/hr/__tests__/CardT2SectionDialog.test.tsx`, `src/components/hr/__tests__/EmployeeFormDialog.test.tsx`.
- Снимок (последний шаг): оба словаря.

**Interfaces:**
- `buildTimeline(rangeFrom: string, rangeTo: string): TimelineModel` — `{ start, totalDays, ticks: {date: Date; left: number}[], todayLeft: number | null, pxPerDay, timelineWidth }`. Формулы — дословно `ResourceGantt.tsx:42-63` (`rangeTo` исключён, деление на `left = 100` возвращается).
- `spanPercent(model, from: Date, toExclusive: Date): { left: number; width: number }` — ровно `ResourceGantt.tsx:146-148`, с `max(1, …)` и нижней границей `0.6`.
- `TimelineGrid` — рамка прокрутки с `TopScrollbar` (`components/ui/dual-scroll`, callback-ref до раннего `return`), шапка делений, колонка подписей, группы и строки; дорожка — render-проп; необязательный фоновый слой (`pointer-events-none`, в DOM до строк) и `onTrackClick(rowKey, day: Date)`. Точную форму пропсов выбирает исполнитель, имена `TimelineGrid`, `buildTimeline`, `spanPercent` обязательны.
- `VacationGantt({ year, lines, staff, editable, onAddAt })`:
  - шкала — `<год>-01-01…<год+1>-01-01`, рисуются деления с `left < 100`;
  - отрезок — `[date_from, date_to + 1)` с обрезкой по 31.12 и признаком «продолжается в <год+1>»;
  - строки и группы по `department_id` (спека §2.4 п.4);
  - подложка — серии `weekend`/`holiday` одним слоем, `useQuery(['production-calendar', year], …)` только в виде «Гант»;
  - пересечения в отделе (п.6), клик → `onAddAt(id, день, день + 13 с обрезкой)` (п.7).

- [ ] **Step 1: `ResourceGanttGeometry.test.tsx` на нетронутом `ResourceGantt`.** Фикстура, таблица шести задач, два деления, линия «сегодня», `minWidth` 804 — дословно спека AC-1; `vi.setSystemTime(new Date('2026-11-20T12:00:00'))`, `TopScrollbar` — заглушкой, как `GanttScroll.test.tsx:20-25`. `it('геометрия отрезков, делений и линии «сегодня» — как до переноса')`. **Должен быть зелёным до правок.** Не сходится — прав код: стоп и сообщение контроллеру, таблица не подгоняется.
  `npx vitest run src/components/tasks/__tests__/ResourceGanttGeometry.test.tsx` — PASS.
- [ ] **Step 2: `TimelineGrid.test.tsx`:**
  - `it('год 2026 — 365 дней и 13 делений, последнее на 100')`, `it('2028 — 366 дней')` (AC-3);
  - `it('spanPercent на модели AC-1 даёт шесть пар таблицы')` (AC-3);
  - `it('однодневный отпуск — ширина 0.6')` (AC-3);
  - `it('переход «пусто → данные» не нарушает порядок хуков')` (AC-2).
- [ ] **Step 3: `VacationGantt.test.tsx`** (размер дорожки — подменой `getBoundingClientRect`, календарь — мок `@/api/calendar`):
  - `it('12 подписей месяцев: янв … дек, без «янв. 2027»')` (AC-3);
  - `it('отпуск 01.07–14.07: отрезок spanPercent(1 июля, 15 июля) и подпись')` (AC-4);
  - `it('отпуск через год обрезан по правому краю и «продолжается в 2027»')` (AC-5);
  - `it('одноимённые отделы — две группы по department_id при любом порядке входа; «Без отдела» последней')` (AC-6);
  - `it('общий день в отделе — пересечение у обоих; другой отдел и соседние дни — нет')` (AC-7);
  - `it('два отпуска одного сотрудника — одна строка; наложенные выделены')` (AC-8);
  - `it('пустые строки — только active и только при editable; terminated с отпуском — есть')` (AC-9);
  - `it('подложка: 2 элемента при 3 и 30 строках, класс праздника, pointer-events-none, слой раньше строк')` (AC-10);
  - `it('пустой календарь — сетка без подложки и без ошибки')` (AC-11);
  - `it('клик по пустому месту: x=912 из 1825 → 2026-07-02…2026-07-15; 30.12 → to 2026-12-31')` (AC-12);
  - `it('клик по отрезку и при editable=false — onAddAt не вызван')` (AC-13);
  - `it('порядок хуков «пусто → данные»')` (AC-2).
- [ ] **Step 4: `HrDocDialogSchedule.test.tsx`** (моки `@/api/hrDocs`, `@/api/hr`, `@/api/calendar`):
  - `it('по умолчанию «Гант», «Список» — прежний ul; ширина max-w-5xl, у приказа — max-w-2xl')` (AC-14);
  - `it('клик заполняет строку добавления и фокус на «Добавить»; запрос только по кнопке')` (AC-15);
  - `it('утверждённый график: строки добавления нет, клик ничего не заполняет')` (AC-16);
  - `it('календарь грузится только в «Ганте», диапазон год-01-01…год-12-31')` (AC-17);
  - `it('выпадающий список — прежний options.employee')` (AC-18).
- [ ] **Step 5: FAIL.** `npx vitest run src/components/gantt/__tests__/TimelineGrid.test.tsx src/features/hr/hrDocs/__tests__/VacationGantt.test.tsx src/features/hr/hrDocs/__tests__/HrDocDialogSchedule.test.tsx`.
- [ ] **Step 6: Реализация.** Сначала `TimelineGrid.tsx` с переносом модели, затем `ResourceGantt` поверх него. Сразу после — `ResourceGanttGeometry.test.tsx` и `GanttScroll.test.tsx` без правок (AC-1, AC-2). Затем `VacationGantt`, `HrDocDialog`, `api/hrDocs.ts`, словари.
- [ ] **Step 7: PASS.** `npx vitest run src/components/tasks/__tests__/ResourceGanttGeometry.test.tsx src/components/gantt/__tests__/TimelineGrid.test.tsx src/features/hr/hrDocs/__tests__/VacationGantt.test.tsx src/features/hr/hrDocs/__tests__/HrDocDialogSchedule.test.tsx src/components/tasks/__tests__/GanttScroll.test.tsx src/features/hr/hrDocs/__tests__/HrDocsPage.test.tsx src/features/hr/hrDocs/__tests__/RegistrationJournalPage.test.tsx src/lib/i18n/__tests__/translationKeys.test.ts src/components/hr/__tests__/CardT2SectionDialog.test.tsx src/components/hr/__tests__/EmployeeFormDialog.test.tsx` — зелёные.
- [ ] **Step 8: tsc и eslint.**
  - полный tsc по G-10: `cd /c/Users/User/Desktop/HTQ-Web/frontend && mkdir -p ../.superpowers/r3-snap/R3.4 && npx tsc --noEmit -p tsconfig.app.json > ../.superpowers/r3-snap/R3.4/tsc.txt 2>&1; grep -c "error TS" ../.superpowers/r3-snap/R3.4/tsc.txt` — **не больше**, чем `grep -c "error TS" ../.superpowers/r3-snap/R3.0/tsc.txt`. Рост — `diff` по файлам из G-10 и исправление в своих файлах (включая новые тест-файлы). Этот `tsc.txt` — база R3.5; при доработке по И-1 он переснимается той же командой;
  - `npx eslint -c eslint.ci.config.js src/components/gantt/TimelineGrid.tsx src/components/tasks/ResourceGantt.tsx src/features/hr/hrDocs/VacationGantt.tsx src/features/hr/hrDocs/HrDocDialog.tsx src/api/hrDocs.ts src/components/tasks/__tests__/ResourceGanttGeometry.test.tsx src/components/gantt/__tests__/TimelineGrid.test.tsx src/features/hr/hrDocs/__tests__/VacationGantt.test.tsx src/features/hr/hrDocs/__tests__/HrDocDialogSchedule.test.tsx` — 0 ошибок.
- [ ] **Step 9: Снимок** `frontend/public/locales/ru/translation.json` и `frontend/public/locales/en/translation.json` в `.superpowers/r3-snap/R3.4/` (G-«Снимки»). `tsc.txt` там уже лежит из Step 8. Если после Step 8 была правка, команда Step 8 повторяется.
- [ ] **Step 10: Commit** (контроллер, в К-1, после коммита R3.3; словари — из снимка R3.4; статус `cc:WIP`; исправления после снимка — по И-1/И-3):
  ```
  feat(hr): график отпусков на диаграмме Ганта — общий каркас TimelineGrid

  ResourceGantt поверх TimelineGrid без изменения вида (геометрия закреплена
  тестом до переноса); VacationGantt — отделы, выходные, пересечения,
  добавление кликом.

  Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
  ```
- [ ] **Step 11 (контроллер, К-2):** браузер, спека §2.4 AC-19 — 1280 и 390 px, график текущего года из «Подготовки данных для К-2» (пересечение 10–14 июля в одном отделе подсвечено), `/tasks/resources` как до волны. Прошла — `cc:完了 [<коммит>]`.

---

### Task R3.5: Мастер создания сотрудника и черновик (п.16) `[tdd:required]`

**Lane:** B. **Depends:** R3.4 (старт — после снимка R3.4; словари — правка поверх него). Коммит — в К-1 после коммита R3.4, то есть после R3.2 с контрактом черновика и `discard_draft` (отступление 3). Спека §2.5, G-3; API-слой и помощники п.17 — отступление 2.

**Files:**
- Modify: `frontend/src/components/hr/EmployeeFormDialog.tsx` — кусок R3.5 из таблицы «Общие файлы внутри полосы»; правка карточки (`employee !== null`) — прежний DOM.
- Create: `frontend/src/components/hr/employeeWizard/steps.ts`, `WizardProgress.tsx`, `useEmployeeDraft.ts`, `__tests__/helpers.ts`.
- Modify: `frontend/src/api/hr.ts`, `frontend/src/types/hr.ts` — весь API-слой и типы п.16–17.
- Modify: `frontend/src/pages/hr/HREmployees.tsx` — чтение черновика, плашка, выбор «Продолжить / Начать заново», сессия.
- Modify: словари — `hr.pages.employees.wizard.*` (в т.ч. `wizard.errors.firstNameRequired`, `wizard.orderTitle.numbered`, `wizard.orderTitle.unnumbered`), `hr.pages.employees.draft.*`.
- Tests:
  - `components/hr/__tests__/EmployeeFormDialog.test.tsx` — тесты создания переносятся на мастер; тест `:386-391` удаляется (AC-9); в фабрику мока добавляются новые функции и заготовка `fetchHireCandidates: vi.fn(async () => [])`;
  - новые: `components/hr/employeeWizard/__tests__/steps.test.ts`, `components/hr/employeeWizard/__tests__/useEmployeeDraft.test.tsx`, `components/hr/__tests__/EmployeeWizard.test.tsx`, `pages/hr/__tests__/HREmployeesDraft.test.tsx`, `api/__tests__/hrWizardApi.test.ts`. У трёх файлов с фабрикой мока `@/api/hr` в ней сразу есть `fetchHireCandidates: vi.fn(async () => [])`.
- Run-only: `src/features/hr/recruitment/__tests__/RecruitmentCardBlocks.test.tsx`, `src/components/hr/__tests__/CardT2SectionDialog.test.tsx`, `src/components/hr/__tests__/EmployeeCardView.test.tsx`, `src/components/hr/__tests__/PositionSubstitutions.test.tsx`, `src/components/hr/OrgChart/__tests__/orgEdit.test.ts`, `src/lib/i18n/__tests__/translationKeys.test.ts`.
- Снимок (последний шаг): оба словаря, `EmployeeFormDialog.tsx`, вывод tsc.

**Interfaces:**
- `types/hr.ts`:
  - `EmployeeDraftData = { form: Record<DraftFormKey, string | null>; card_t2?: { financial?: Record<string, string | null>; personal?: Record<string, string | null> } }`;
  - `EmployeeDraftOut = { step: number; data: EmployeeDraftData; updated_at: string }`;
  - `HireCandidate = { id; candidate_name; effective_date; created_at; approval_state; registration: { label: string; … } | null; position_id; position_name; department_id; department_title; can_link: boolean }`;
  - `HireOrderResult = { id: number; state: 'draft' | 'pending' | 'approved' | 'rejected' | 'rework'; linked: boolean; history_written: boolean; registration: { label: string } | null; error?: { code: string; detail: string } }`;
  - `EmployeeCreateResult = Employee & { hire_order?: HireOrderResult | null }`.
- `api/hr.ts`:
  - `fetchEmployeeDraft(): Promise<{ draft: EmployeeDraftOut | null }>` — `GET ${HR}employees/draft`;
  - `saveEmployeeDraft(body: { step: number; data: EmployeeDraftData })` — `PUT`;
  - `deleteEmployeeDraft()` — `DELETE`;
  - `fetchHireCandidates({ last_name, first_name, middle_name }): Promise<HireCandidate[]>` — `GET ${HR}orders/hire-candidates` с `params`, ответ `items`;
  - `createEmployeeWithCard` возвращает `EmployeeCreateResult` (тело — по-прежнему `Record<string, unknown>`).
- `steps.ts`:
  - `STATUS_TO_BACKEND` (переносится из `EmployeeFormDialog.tsx:118-124`);
  - `CANONICAL_STEPS` (1…7);
  - `editableT2Sections(permissions)`, `visibleSteps(editableSections)`;
  - `creationNames(form, selectedUser)` — формула спеки §2.5 п.4;
  - `type Translate = (key: string, defaultValue: string, values?: Record<string, unknown>) => string` (отступление 7);
  - `validateStep(step, form, t2Form, selectedUser, t: Translate)` → `Record<string, string>` готовых текстов; ключи — `hr.pages.employees.errors.*` (прежние) и `hr.pages.employees.wizard.errors.firstNameRequired`; деньги — `t(<ключ из validateT2Money>, …)`;
  - `createsNoHireOrder(status) = STATUS_TO_BACKEND[status] === 'terminated'`;
  - `hireOrderTitle(c, t: Translate)` — `t('hr.pages.employees.wizard.orderTitle.numbered', 'Приказ {{label}}', { label: c.registration.label })` или `t('hr.pages.employees.wizard.orderTitle.unnumbered', 'Приказ без номера от {{date}}', { date: almatyDate(c.created_at) })`;
  - `almatyDate(iso: string): string` — `дд.мм.гггг` календарной даты момента в `Asia/Almaty` (отступление 7), экспортируется для теста.
- `useEmployeeDraft({ session: DraftSession | undefined, open, snapshot: () => body })` → `{ onServer, dirty, markDirty(), flushNow(step), settle(): Promise<void>, resume() }`, где `DraftSession = { kind: 'ready'; initial: EmployeeDraftOut | null } | { kind: 'unavailable' }` (экспорт из `useEmployeeDraft.ts`):
  - сохранение — мутация `mutationKey: ['hr-employee-draft', 'save']`, по завершении — `invalidateQueries(['hr-employee-draft'])`;
  - правила PUT (а)/(б)/(в), не больше одного PUT в полёте, гашение таймера — спека §2.5 п.5;
  - без `session` и при `unavailable` — не пишет никогда.
- `EmployeeFormDialog` — новый необязательный проп `draft?: DraftSession`. Он читается один раз на открытие (снимок, спека §2.5 п.5). Прочие пропы прежние.
- `HREmployees` хранит `useState<DraftSession | null>` и передаёт его мастеру (не `draftQuery.data`). Запрос — `useQuery({queryKey: ['hr-employee-draft'], queryFn: fetchEmployeeDraft, enabled: canCreateEmployee, retry: false})`. Кнопка и `?action=new` ждут ответа (спека §2.5 п.6).

- [ ] **Step 1: `steps.test.ts`:**
  - `it('видимые шаги по секциям: 7/6/5')`, `it('editableT2Sections — то же условие, что форма')` (AC-2, AC-3);
  - `it('validateStep: фамилия, имя, почта на шаге 2; отдел и должность на 3; дата приёма на 4; деньги на 5; 1, 6, 7 без ошибок')` (AC-3);
  - `it('validateStep: каждый текст ошибки прошёл через t, ключи есть в ru и en')` (отступление 7). Поддельный `t = (k, d, v) => '⟦' + k + '⟧' + interpolate(d, v)`; все значения ошибок шагов 2–5 начинаются с `⟦`; каждый ключ из `⟦…⟧` находится в `public/locales/ru/translation.json` и `…/en/translation.json` (разбор по точкам, как `src/lib/i18n/__tests__/translationKeys.test.ts`);
  - `it('creationNames: обрезка, имя из учётки, отчество только из формы')` (AC-8, AC-35);
  - `it('createsNoHireOrder: true для dismissed и terminated; false для active, inactive, on_leave, неизвестного')` (спека §2.6 AC-17, отступление 2);
  - `it('hireOrderTitle: «Приказ № 12-к от 20.11.2026» и «Приказ без номера от 15.11.2026», без двух «от»')` (спека §2.6 AC-4, на функции). С настоящей интерполяцией (`(k, d, v) => interpolate(d, v)`): `registration.label = '№ 12-к от 20.11.2026'` → ровно «Приказ № 12-к от 20.11.2026»; `registration: null`, `created_at: '2026-11-15T10:00:00+05:00'` → «Приказ без номера от 15.11.2026»; ни в одной строке нет `/ от .* от /`. С поддельным `t` из соседнего теста обе подписи начинаются с `⟦hr.pages.employees.wizard.orderTitle.`, и оба ключа есть в ru и en;
  - `it('almatyDate: календарная дата в Asia/Almaty, а не в зоне браузера')` (отступление 7): `'2026-11-14T18:59:00Z'` → «14.11.2026», `'2026-11-14T19:00:00Z'` → «15.11.2026» (полночь по Алматы, UTC+5), `'2026-11-15T10:00:00+05:00'` → «15.11.2026». У момента `19:00Z` дата в UTC (14-е) и в Алматы (15-е) разная, поэтому реализация через зону браузера (`toLocaleDateString()` без `timeZone`) падает на любой машине вне UTC+5, в том числе в CI (UTC).
- [ ] **Step 2: `hrWizardApi.test.ts`** (мок `@/api/client`, как `card/__tests__/CardModal.test.tsx:25-26`): `it('черновик — GET/PUT/DELETE employees/draft')`, `it('fetchHireCandidates — GET orders/hire-candidates с ФИО в params, ответ — items')`.
- [ ] **Step 3: `useEmployeeDraft.test.tsx`** (`renderHook`, G-17):
  - `it('правка → через 999 мс saveEmployeeDraft не вызван, через 1000 мс — один вызов; две правки с интервалом 500 мс — один вызов через 1 с после второй')` (AC-11). Утверждения: после `advanceTimersByTimeAsync(999)` — `not.toHaveBeenCalled()`, после ещё `1` — `toHaveBeenCalledTimes(1)`. Во втором случае — правка, 500 мс, правка, затем 999 мс без вызова и ещё 1 мс — ровно один. Граница 999/1000 обязательна: без неё прошла бы и задержка 0 или 500 мс;
  - `it('settle() гасит таймер на взводе; resume() и новая правка — PUT через 1 с')` (AC-18, ветка хука);
  - `it('правка во время PUT — следующий после завершения')`;
  - `it('без session и при unavailable — ни одного PUT')`.
- [ ] **Step 4: `EmployeeWizard.test.tsx`** (правило `clickCreateWhenEnabled` спеки §2.5 для каждого «Создать»; мок `@/api/hr` фабрикой с заготовкой `fetchHireCandidates`):
  - `it('7 шагов, «Шаг 1 из 7», 14 %; без паспорта — 6; без обоих — 5')` (AC-2);
  - `it('«Далее» с ошибками остаётся, без — следующий шаг')` (AC-4);
  - `it('правка фамилии в мастере: через 999 мс PUT нет, через 1000 мс — один PUT с новой фамилией')` (AC-11 на уровне мастера; граница в хуке — `useEmployeeDraft.test.tsx`). Мастер открыт с `draft={{ kind: 'ready', initial: null }}`, `vi.useFakeTimers({ shouldAdvanceTime: true })`, `userEvent.setup({ advanceTimers: vi.advanceTimersByTime })`; «Далее» с шага 1 на шаг 2 (PUT нет: правок не было, черновика нет — спека §2.5 п.5 (б)), ввод «Иванов» в поле фамилии; `await vi.advanceTimersByTimeAsync(999)` → `saveEmployeeDraft` не вызван; ещё `1` → вызван ровно один раз, `body.data.form.last_name === 'Иванов'`, `body.step === 2`. Ловит разрыв связки «поле → `markDirty`» в диалоге, которую тест хука не видит;
  - `it('«Назад» без проверки')` (AC-5);
  - `it('кнопки шагов до дальнего')` (AC-6);
  - `it('«Создать» открывает первый шаг с ошибкой')` (AC-7);
  - `it('тело создания — toMatchObject, обрезанные ФИО, без termination_date, discard_draft при черновике')` (AC-8);
  - `it('пустой мастер ничего не пишет')` (AC-10);
  - `it('тело черновика: канонический step, только editableSections, null вместо пустых, без пароля')` (AC-12);
  - `it('«Далее» пишет сразу — после правки и у заведённого черновика без правок')` (AC-13);
  - `it('«Свернуть», крестик, Esc — сохранить, не удалять')` (AC-14);
  - `it('«Отмена» → «Удалить» / «Оставить»')` (AC-15);
  - `it('ошибка сохранения — тост, форма работает')` (AC-16);
  - `it('prefill без draft — ни одного запроса черновика, тело без discard_draft')` (AC-17);
  - `it('смена шага гасит таймер, POST после неё, после POST — ни одного PUT')` (AC-18);
  - `it('PUT в полёте — POST после него')` (AC-19);
  - `it('закрытие после успеха без сохранения')` (AC-20);
  - `it('ошибка создания возобновляет автосохранение')` (AC-21);
  - `it('ни хранилищ, ни значений полей в console.*; warn — статус и code')` (AC-28, со сценарием 422 `Invalid decimal for salary: '12abc9'`);
  - `it('без права создания — текст отказа, ни шагов, ни полей, ни запросов; при загрузке прав — «Загрузка…»')` (AC-30);
  - `it('новый проп draft у открытого мастера ничего не меняет; повторное открытие берёт новый')` (AC-37).
- [ ] **Step 5: `HREmployeesDraft.test.tsx`:**
  - `it('плашка, выбор «Продолжить / Начать заново», шаг 3')` (AC-22);
  - `it('кнопки плашки выключены, пока PUT в полёте')` (AC-23);
  - `it('шаг без права — ближайший предыдущий видимый')` (AC-24);
  - `it('без права создания черновик не запрашивается')` (AC-25);
  - `it('?action=new при черновике — тот же выбор')` (AC-26);
  - `it('после создания плашка исчезает')` (AC-27);
  - `it('мастер ждёт чтения черновика')` (AC-31);
  - `it('чтение упало — черновик не ведётся')` (AC-32);
  - `it('«Начать заново»: ошибка DELETE — мастер не открыт; успех — пустой мастер, PUT после правки')` (AC-33);
  - `it('после «Свернуть» кнопки ждут перечитывания и открывают второй ответ')` (AC-34);
  - `it('перечитывание посреди сеанса не меняет мастер')` (AC-36);
  - `it('имя из учётки засчитывается, тело и ФИО совпадают')` (AC-35).
- [ ] **Step 6: `EmployeeFormDialog.test.tsx`.** Перенос создания на мастер поимённо (AC-9), удаление `:386-391`, тела тестов правки не меняются (AC-1, первая половина), фабрика мока дополнена (с `fetchHireCandidates`). Новый тест на вторую половину AC-1 — прежние тесты правки её не проверяют: `it('в режиме правки нет «Шаг N из M» и «Далее»')`. Диалог открыт с `employee` (существующая карточка, права правки). Утверждения: `queryByText(/Шаг \d+ из \d+/)` — `null`; `queryByRole('button', { name: /Далее/ })` — `null`; `queryByRole('progressbar')` — `null`; кнопка сохранения правки на месте.
- [ ] **Step 7: FAIL.** `npx vitest run src/components/hr/employeeWizard/__tests__/steps.test.ts src/api/__tests__/hrWizardApi.test.ts src/components/hr/employeeWizard/__tests__/useEmployeeDraft.test.tsx src/components/hr/__tests__/EmployeeWizard.test.tsx src/pages/hr/__tests__/HREmployeesDraft.test.tsx src/components/hr/__tests__/EmployeeFormDialog.test.tsx`.
- [ ] **Step 8: Реализация:** `types/hr.ts` и `api/hr.ts` → `steps.ts` → `useEmployeeDraft.ts` → `WizardProgress.tsx` → `EmployeeFormDialog.tsx` (поля во фрагменты, правка рендерит их подряд; мастер; экран без права; удалить `console.debug` создания; сузить `console.warn`) → `HREmployees.tsx` → словари.
- [ ] **Step 9: PASS.** Команда Step 7 плюс run-only: `src/features/hr/recruitment/__tests__/RecruitmentCardBlocks.test.tsx src/components/hr/__tests__/CardT2SectionDialog.test.tsx src/components/hr/__tests__/EmployeeCardView.test.tsx src/components/hr/__tests__/PositionSubstitutions.test.tsx src/components/hr/OrgChart/__tests__/orgEdit.test.ts src/lib/i18n/__tests__/translationKeys.test.ts` — зелёные (AC-29).
- [ ] **Step 10: tsc и eslint.**
  - полный tsc по G-10: `cd /c/Users/User/Desktop/HTQ-Web/frontend && mkdir -p ../.superpowers/r3-snap/R3.5 && npx tsc --noEmit -p tsconfig.app.json > ../.superpowers/r3-snap/R3.5/tsc.txt 2>&1; grep -c "error TS" ../.superpowers/r3-snap/R3.5/tsc.txt` — **не больше**, чем `grep -c "error TS" ../.superpowers/r3-snap/R3.4/tsc.txt`. Сверка по полному числу ловит и `EmployeeWizard.test.tsx`, `hrWizardApi.test.ts`, `HREmployeesDraft.test.tsx`, и любые файлы `src`, которые импортируют изменённые `types/hr.ts` и `api/hr.ts`;
  - eslint по всем 14 файлам задачи (словари не линтуются) — 0 ошибок, новых `react-hooks/*` нет:
    ```bash
    cd /c/Users/User/Desktop/HTQ-Web/frontend && npx eslint -c eslint.ci.config.js src/components/hr/EmployeeFormDialog.tsx src/components/hr/employeeWizard/steps.ts src/components/hr/employeeWizard/WizardProgress.tsx src/components/hr/employeeWizard/useEmployeeDraft.ts src/components/hr/employeeWizard/__tests__/helpers.ts src/api/hr.ts src/types/hr.ts src/pages/hr/HREmployees.tsx src/components/hr/__tests__/EmployeeFormDialog.test.tsx src/components/hr/employeeWizard/__tests__/steps.test.ts src/components/hr/employeeWizard/__tests__/useEmployeeDraft.test.tsx src/components/hr/__tests__/EmployeeWizard.test.tsx src/pages/hr/__tests__/HREmployeesDraft.test.tsx src/api/__tests__/hrWizardApi.test.ts
    ```
- [ ] **Step 11: Снимок.**
  - Оба словаря и `frontend/src/components/hr/EmployeeFormDialog.tsx` — в `.superpowers/r3-snap/R3.5/` (G-«Снимки»).
  - `.superpowers/r3-snap/R3.5/tsc.txt` уже снят в Step 10 на итоговом дереве задачи — это база R3.6 (G-10). Если после Step 10 была правка, команда Step 10 повторяется.
  - Контрольные суммы файлов R3.5, которые R3.6 трогать не должна: `cd /c/Users/User/Desktop/HTQ-Web && sha256sum frontend/src/api/hr.ts frontend/src/types/hr.ts frontend/src/pages/hr/HREmployees.tsx frontend/src/components/hr/employeeWizard/steps.ts frontend/src/components/hr/employeeWizard/WizardProgress.tsx frontend/src/components/hr/employeeWizard/useEmployeeDraft.ts frontend/src/components/hr/employeeWizard/__tests__/helpers.ts frontend/src/components/hr/employeeWizard/__tests__/steps.test.ts frontend/src/components/hr/employeeWizard/__tests__/useEmployeeDraft.test.tsx frontend/src/components/hr/__tests__/EmployeeFormDialog.test.tsx frontend/src/components/hr/__tests__/EmployeeWizard.test.tsx frontend/src/pages/hr/__tests__/HREmployeesDraft.test.tsx frontend/src/api/__tests__/hrWizardApi.test.ts > .superpowers/r3-snap/R3.5/exclusive.sha256` (R3.6 Step 6).
- [ ] **Step 12: Commit** (контроллер, в К-1, после коммитов R3.2 и R3.4; словари и `EmployeeFormDialog.tsx` — из снимка R3.5, остальное — из дерева; статус `cc:WIP`; исправления после снимка — по И-1/И-3):
  ```
  feat(hr): мастер создания сотрудника — шаги, прогресс, черновик на сервере

  Черновик читает HREmployees, мастер открывается после ответа; автосохранение
  с задержкой 1 с, settle() перед созданием и удалением; console.debug
  создания удалён. API-слой приказа о приёме (fetchHireCandidates, типы) —
  здесь же, используется в следующей задаче.

  Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
  ```
- [ ] **Step 13 (контроллер, К-2):** браузер, спека §2.5 AC-38 (1280 и 390 px, «Свернуть» → «Продолжить» из другого браузера, после создания плашки нет). Прошла — `cc:完了 [<коммит>]`.

---

### Task R3.6: Шаг «Проверка» — выбор приказа о приёме (п.17) `[tdd:required]`

**Lane:** B. **Depends:** R3.5 (старт — после снимка R3.5; общие `EmployeeFormDialog.tsx` и словари — правка поверх него; API-слой и помощники — из R3.5). Коммит — в К-1 после коммита R3.5, то есть после R3.3 с контрактом `hire_order` (отступление 3). Спека §2.6, кроме п.1 и п.7 (они в R3.5, отступление 2).

**Files:**
- Create: `frontend/src/components/hr/employeeWizard/HireOrderChoice.tsx`.
- Modify: `frontend/src/components/hr/EmployeeFormDialog.tsx` — кусок R3.6 из таблицы «Общие файлы внутри полосы».
- Modify: словари — `hr.pages.employees.hireOrder.*`.
- Create tests: `frontend/src/components/hr/employeeWizard/__tests__/HireOrderChoice.test.tsx`, `frontend/src/components/hr/__tests__/EmployeeWizardHireOrder.test.tsx`.
- Run-only: `src/components/hr/__tests__/EmployeeFormDialog.test.tsx`, `src/components/hr/__tests__/EmployeeWizard.test.tsx`, `src/pages/hr/__tests__/HREmployeesDraft.test.tsx`, `src/components/hr/employeeWizard/__tests__/steps.test.ts`, `src/api/__tests__/hrWizardApi.test.ts`, `src/features/hr/recruitment/__tests__/RecruitmentCardBlocks.test.tsx`, `src/components/hr/__tests__/CardT2SectionDialog.test.tsx`, `src/lib/i18n/__tests__/translationKeys.test.ts`.
- Не трогать: `api/hr.ts`, `types/hr.ts`, `steps.ts`, `steps.test.ts`, `useEmployeeDraft.ts`, `HREmployees.tsx` и три тест-файла R3.5. Не хватает помощника или функции API — стоп и вопрос контроллеру: это сигнал, что отступление 2 что-то упустило.

**Interfaces:**
- `HireOrderChoice({ enabled, names, form, value, onChange, canViewOrders })` → блок шага 7. Внутри — `useQuery({ queryKey: ['hr-hire-candidates', last_name, first_name, middle_name], queryFn: …, enabled, retry: false, staleTime: 0, refetchOnMount: 'always' })` по `creationNames`. Наружу блок отдаёт выбор `{link_id} | {create: true} | null` и признак «можно создавать» (`ready: boolean`): `false`, пока `isFetching`, пока при найденных приказах ничего не выбрано, и при ошибке без пункта «без проверки» (спека §2.6 п.2–3). Точную форму пропсов выбирает исполнитель. Подпись пункта — `hireOrderTitle(c, t)` из `steps.ts` с `t` из `useTranslation()`, своих строк подписи и своего форматирования даты блок не заводит (отступление 7). Тексты блока и тостов — `t('hr.pages.employees.hireOrder.…', '<русский по умолчанию>')`.
- `EmployeeFormDialog` (поверх снимка R3.5):
  - запрос идёт, если не `createsNoHireOrder(form.status)` и есть `can('hr.orders', 'view')`;
  - «Создать» `disabled`, пока блок не готов;
  - тело получает `hire_order`;
  - после успеха — тост по `hire_order.state` / `linked` / `error.code`, ссылка `/hr/orders/<id>` — только при `can('hr.orders', 'view')` (спека §2.6 п.5);
  - 409 `hire_order_unavailable`/`hire_order_mismatch` и 403 `hire_order_forbidden` — остаться на шаге 7, показать текст сервера, перезапросить кандидатов, сбросить выбор (п.6).

- [ ] **Step 1: `HireOrderChoice.test.tsx`:**
  - `it('пока ответа нет — «Проверяем…», пункты и готовность выключены')` (AC-15);
  - `it('два приказа: подписи, состояние, дата; ничего не выбрано; не готов')` (AC-4);
  - `it('выбор приказа → {link_id}; «Создать новый» → {create: true}')` (AC-5);
  - `it('другая должность и can_link=false — пункт выключен с пояснением')` (AC-6);
  - `it('дата вступления ≠ дате приёма — предупреждение')` (AC-7);
  - `it('оклада нет')` (AC-14);
  - `it('ошибка: «Повторить», «без проверки» с предупреждением; удачный повтор снимает пункт')` (AC-16, на уровне блока; тело POST и кнопка мастера — в `EmployeeWizardHireOrder.test.tsx`);
  - `it('смена ФИО — новый запрос и сброс выбора')` (AC-15);
  - `it('rework подписан «на доработке…»')`.
- [ ] **Step 2: `EmployeeWizardHireOrder.test.tsx`** (мок `@/api/hr` фабрикой, `clickCreateWhenEnabled` из `employeeWizard/__tests__/helpers.ts`):
  - `it('без hr.orders:view — запроса нет, «будет создан…», тело {create: true}')` (AC-1);
  - `it('статус «Уволен» — запроса нет, «не создаётся»')` (AC-2);
  - `it('запрос с ФИО формы; пустой ответ — «Создать» активна')` (AC-3);
  - `it('выбор обязателен: без выбора клик не создаёт')` (AC-4);
  - `it('тосты по всем вариантам п.5, «без номера» и метка без второго «от»')` (AC-8);
  - `it('ссылка на приказ только при hr.orders:view')` (AC-9);
  - `it('pending с error — тост «отправлен»')` (AC-10);
  - `it('409/403 — шаг 7, текст сервера, перезапрос, выбор сброшен, пункты выключены, пока перезапрос в полёте; повторное открытие с кэшем')` (AC-11);
  - `it('после 409 пустой ответ — {create: true}')` (AC-12);
  - `it('prefill — поиск по ФИО кандидата, выбор обязателен')` (AC-13);
  - `it('поиск в полёте и смена отчества')` (AC-15);
  - `it('ФИО поиска = ФИО тела при имени из учётки')` (AC-17);
  - `it('заготовка мока работает: умолчания → fetchHireCandidates вызван, «Создать» без выбора, тело {create: true}')` (AC-18, новый тест);
  - `it('без права создания поиска приказов нет')` (AC-19);
  - `it('поиск упал: «Создать» disabled; «без проверки» — «Создать» активна, тело POST {create: true}; удачный повтор с приказом — пункта нет, без выбора не создаёт')` (AC-16, на уровне диалога). Сценарий:
    1. первый `fetchHireCandidates` отклонён — на шаге 7 текст «Не удалось проверить…», «Создать» `disabled`;
    2. выбор «Создать новый приказ без проверки» — предупреждение видно, «Создать» активна; клик — `createEmployeeWithCard` вызван один раз, `expect(body.hire_order).toEqual({ create: true })`;
    3. в отдельном прогоне того же теста (`it.each` или второй `render`): отказ, затем «Повторить» — второй вызов вернул один приказ. Пункта «без проверки» нет, «Создать» `disabled`, клик без выбора `createEmployeeWithCard` не вызывает. После выбора приказа — тело `{ link_id: <id> }`.
- [ ] **Step 3: FAIL.** `npx vitest run src/components/hr/employeeWizard/__tests__/HireOrderChoice.test.tsx src/components/hr/__tests__/EmployeeWizardHireOrder.test.tsx`.
- [ ] **Step 4: Реализация:** `HireOrderChoice.tsx` → встраивание в `EmployeeFormDialog.tsx` → словари.
- [ ] **Step 5: PASS.** Команда Step 3 плюс все run-only файлы списка — зелёные. Три тест-файла R3.5 гоняются **целиком** (AC-18).
- [ ] **Step 6: Неизменность файлов R3.5** (отступление 2, спека AC-18). `git diff` здесь не помогает: в дереве лежат незакоммиченные правки R3.5. Поэтому сверка идёт по контрольным суммам, которые R3.5 записала последним шагом: `cd /c/Users/User/Desktop/HTQ-Web && sha256sum -c .superpowers/r3-snap/R3.5/exclusive.sha256` — все `OK`. Строка `FAILED` значит, что R3.6 тронула файл R3.5: правку откатить и вынести в вопрос контроллеру. Контроллер в К-1 дополнительно сверяет, что в коммите R3.6 нет ни одного файла вне её списка (`git diff --cached --name-only`).
- [ ] **Step 7: tsc и eslint.**
  - полный tsc по G-10: `cd /c/Users/User/Desktop/HTQ-Web/frontend && mkdir -p ../.superpowers/r3-snap/R3.6 && npx tsc --noEmit -p tsconfig.app.json > ../.superpowers/r3-snap/R3.6/tsc.txt 2>&1; grep -c "error TS" ../.superpowers/r3-snap/R3.6/tsc.txt` — **не больше**, чем `grep -c "error TS" ../.superpowers/r3-snap/R3.5/tsc.txt` (ловит и `EmployeeWizardHireOrder.test.tsx`, `HireOrderChoice.test.tsx`). Число — в отчёт, это итог полосы B для К-1;
  - `npx eslint -c eslint.ci.config.js src/components/hr/employeeWizard/HireOrderChoice.tsx src/components/hr/EmployeeFormDialog.tsx src/components/hr/employeeWizard/__tests__/HireOrderChoice.test.tsx src/components/hr/__tests__/EmployeeWizardHireOrder.test.tsx` — 0 ошибок.
- [ ] **Step 8: Commit** (контроллер, в К-1, после коммитов R3.3 и R3.5; файлы — из дерева, поверх закоммиченных снимков R3.5; статус `cc:WIP`; исправления — по И-2, в кусках R3.5 — только по И-3):
  ```
  feat(hr): шаг «Проверка» — поиск заведённого приказа о приёме, связь или новый

  Пока поиск идёт или выбор не сделан, «Создать» недоступна; итог — тост по
  состоянию приказа, ссылка на приказ — только держателю hr.orders:view.

  Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
  ```
- [ ] **Step 9 (контроллер, К-2):** браузер, спека §2.6 AC-20 (стенд с маршрутом `hr.personnel_order` и без него; связь — с приказом «Проверкин Кандидат» из «Подготовки данных для К-2», отдел и должность — из вывода скрипта). Прошла — `cc:完了 [<коммит>]`.

---

### Task R3.7: Документация по итогам волны `[tdd:skip:docs-only]`

**Lane:** A (последней). **Depends:** R3.3, R3.6 — начинать, когда полоса A закончила R3.3, а полоса B закончила R3.6 (файлы для `STRUCTURE.md` уже в дереве). К-2 — не задача и в Depends не входит: после К-2 идёт только **коммит** R3.7. Спека §2.7.

**Перед коммитом задачи (контроллер, К-1)** — полная проверка дерева, когда обе полосы закончили R3.1…R3.6 (R3.7 в это время может идти, её файлы проверок не меняют):
- `npx tsc --noEmit -p tsconfig.app.json` — не больше базы R3.0;
- `npx vitest run` — падения только из списка R3.0;
- `npx eslint . -c eslint.ci.config.js` — 0 ошибок;
- `npm run build` — бюджет не превышен;
- бэкенд — `-m pytest apps/core/tests/test_app_isolation.py apps/access/tests/test_gate.py apps/core/tests/test_invariants.py apps/hr/tests/test_employee_draft.py apps/hr/tests/test_hire_order.py apps/hr/tests/test_vacation_schedule.py apps/hr/tests/test_hr_documents_visible.py apps/hr/tests/test_approval_subjects.py apps/signoff/tests/test_latest_process_states.py -q`;
- `makemigrations --check --dry-run` — «No changes detected».

- широкий прогон pytest — не повторяется, если `backend/` не менялся после последнего лога `wide-<n>.log` R3.3 (он зелёный). Любая правка `backend/` после него — повтор скриптом `.superpowers/r3-snap/R3.3/wide.sh` (G-11а).

Рост ошибок или новое падение — сверка по файлам и возврат виновной задаче **строго по правилу исправлений И-1…И-3** (G-«Снимки» и «К-1: падение»). По И-2 исправление идёт до коммита задачи, по И-3 — после коммитов R3.1…R3.6, отдельным `fix(…)`. Затем — коммиты R3.1…R3.6 по снимкам (G-«Снимки»), после них `git diff HEAD -- backend/apps/hr/views.py backend/apps/hr/urls.py backend/apps/hr/schemas.py frontend/public/locales frontend/src/components/hr/EmployeeFormDialog.tsx` пуст.

**Files:**
- Modify: `API.md`:
  - раздел `apps.hr` (`:448-…`): строка `employees/` (`:452`), новые строки `employees/draft` и `orders/hire-candidates`, строка `vacation-schedules/{id}/lines` (`:483`);
  - раздел `apps.signoff` — `latest_process_states`.
- Modify: `STRUCTURE.md` — `components/gantt/`, `components/hr/employeeWizard/`, сервисы `hr` (`hire_order_service.py`, `employee_draft_service.py`).
- Modify: `CLAUDE.md` — абзац «Кадровые решения согласуются движком signoff» (`:219`) и фраза о черновике.

- [ ] **Step 1: `API.md`** — по спеке §2.7 п.1. Сюда же — оговорка про `LC_CTYPE` и проверочный запрос из спеки §3 «Риски».
- [ ] **Step 2: `STRUCTURE.md`** — по спеке §2.7 п.2. Имена файлов сверить с деревом (`ls frontend/src/components/gantt frontend/src/components/hr/employeeWizard`).
- [ ] **Step 3: `CLAUDE.md`** — по спеке §2.7 п.3: эффект утверждения по-прежнему один, а создание карточки через `POST employees/` заводит или связывает приказ; `write_order_history` под `FOR UPDATE`; сторожа `test_create_employee_files_hire_order`, `test_linking_existing_hire_order_creates_no_second`, `test_linking_approved_hire_order_writes_history`; `EmployeeDraft`, `hr/0050`, на бою — `migrate_companies`.
- [ ] **Step 4: Проверка** (из корня):
  - `for w in "employees/draft" "orders/hire-candidates" hire_order_unavailable hire_order_forbidden discard_draft latest_process_states LC_CTYPE; do grep -cF "$w" API.md; done` — каждое ≥ 1 (AC-1);
  - `for w in TimelineGrid VacationGantt employeeWizard hire_order_service; do grep -c "$w" STRUCTURE.md; done` — каждое ≥ 1 (AC-2);
  - `for w in test_create_employee_files_hire_order write_order_history EmployeeDraft hr/0050; do grep -cF "$w" CLAUDE.md; done` — каждое ≥ 1 (AC-3);
  - `git diff --stat -- API.md STRUCTURE.md CLAUDE.md` — только эти три файла.
- [ ] **Step 5: Commit** (контроллер, после К-2; в отчёте — результат запроса локали со стенда и id маршрута стенда; + `Plans.md`: `cc:完了` у R3.4–R3.6, хеши `[<хеш8>]` у R3.0…R3.6 одной правкой, у R3.7 — `cc:完了` без хеша, отступление 5):
  ```
  docs: волна 3 — черновик сотрудника, приказ о приёме, график отпусков (API.md, STRUCTURE.md, CLAUDE.md)

  Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
  ```

---

### Итог волны (контроллер)

- [ ] Порядок коммитов: R3.0 → R3.1 → R3.2 → R3.3 → R3.4 → R3.5 → R3.6 (К-1, по снимкам) → `fix(…)` по И-3, если были → К-2 → R3.7. После R3.6 `git diff HEAD` по общим файлам пуст.
- [ ] К-2 пройдена: §2.4 AC-19, §2.5 AC-38, §2.6 AC-20. Запрос локали на стенде — оба `t`; `f` — стоп выкатки п.17 и вопрос владельцу (спека §3 «Риски»).
- [ ] `Plans.md`: строки R3.0…R3.6 — `cc:完了 [<хеш8>]` (хеши внесены в коммите R3.7), R3.7 — `cc:完了` без хеша (свой хеш коммит нести не может; дописывается в первом следующем коммите, который правит `Plans.md`, отступление 5).
- [ ] Ревью всей волны свежим проверяющим (`superpowers:requesting-code-review` / `harness-review`). Исправления — отдельными коммитами `fix(…)` в файлы задач, которым они принадлежат (И-3, шаг 3). Правка `backend/` — с повтором широкого прогона (G-11а).
- [ ] Каталог `.superpowers/r3-snap/` можно удалить после ревью. Пуш и PR — только по отдельной команде пользователя.
