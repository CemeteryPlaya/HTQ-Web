# Доработки по ревью — волна 2 (файлы): план реализации

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Пункты 7 и 15 дизайна. Файл отдела открывается в предпросмотре и скачивается по подписанной ссылке на 5 минут. У файла есть «Свойства» с правкой описания. «Поделиться» даёт доступ коллеге или ссылку «только сотрудникам» / «любому», с журналом открытий, IP и отзывом. Ссылка открывается на странице `/s/f/<token>`. Документы «Личного дела» открываются в том же предпросмотре.

**Architecture:** Бэкенд: подписанная ссылка с режимом «скачать» в `media_files.interface.signed_url`; ручки ссылки, карточки и описания файла отдела; модели `DepartmentFileShare` и `DepartmentFileShareEvent` (миграция `hr/0049`, expand); сервис доступа и ссылок; пара `urls_file_shares.py` ↔ `views_file_shares.py`; `companies.interface.login_members`; маскирование токена в `htqweb/logmask.py` и nginx. Фронт: общий `components/files/FilePreview.tsx` с рендерами в `preview/*` (ленивые `docx-preview` и `xlsx`); «Файлы отдела» с «Просмотром», «Скачать», «Свойствами» и «Поделиться»; вкладка «Мне поделились»; страница ссылки `pages/public/SharedFile.tsx` со своим `fetch` и без оболочки приложения; проп `preview` у `FilesPanel`. Работа делится на две полосы исполнителей A и B с непересекающимися наборами файлов. Коммит на задачу делает контроллер по списку файлов задачи.

**Tech Stack:** Django 5.2.7 + pytest-django (Python 3.14, корневой `.venv`, Postgres `:55432`), React 18 + Vite + TanStack Query + shadcn/Radix, vitest + @testing-library/react (+ `userEvent`), `docx-preview` (npm), SheetJS `xlsx` 0.20.3 (официальный архив `cdn.sheetjs.com`).

**Источники и старшинство:** [дизайн](2026-11-30-review-fixes-design.md) (решения владельца 30.11, пункты 7 и 15) → [спека волны](2026-11-30-review-fixes-wave2-spec.md) (ред. 5, оценка 8.5; номера строк сверены с `sanzhar` @ `f27d3f71`) → этот план. Поведение и критерии приёмки — ровно спековые: где план кратко пересказывает правило, действует текст спеки, ссылка вида «спека §2.3 п.5» ведёт туда. План меняет только раскладку задач по полосам и владение общими файлами (три отступления ниже). Пути проверены по дереву 30.11. Все изменяемые и «гоняемые» файлы существуют. Новые файлы помечены «новый». Каталогов `components/files/preview/`, `pages/departmentFiles/` и `app/components/__tests__/` ещё нет; сам каталог `app/components/` есть (`AppErrorBoundary.tsx`, `PageLoader.tsx`, `ScrollToTop.tsx`), `AppShellGate.tsx` ложится рядом. Файла `features/hr/personnelFile/__tests__/ChecklistView.test.tsx` тоже ещё нет.

**Ред. 2 плана (30.11, по ревью 7.8):**
- замер бандла в R2.4 идёт через временный ленивый импорт `FilePreview` в `DepartmentFiles.tsx`, иначе сборщик не создаёт чанков `xlsx` и `docx-preview`;
- после коммита R2.5 добавлена точка контроллера К-2: `npm run build` и снимок tsc — база R2.6;
- обе проверки в браузере (AC-12 R2.5 и AC-20 R2.6) сведены в одну точку К-3, когда у обеих полос нет незакоммиченных правок. Стенд монтирует `./backend` и работает на `runserver`, а Vite показывает всё рабочее дерево;
- уточнены сигнатура `build_file_url`, тип `mime_type`, цели подмены `notify` и счётчика `get_users_brief`, приём `vi.stubEnv` в R2.6, а также `mode` у `loadLink` в R2.7.

**Отступления от спеки (три):**

**1. R2.7 (п.15) переходит в полосу A.** Спека ставит её в B между R2.4 и R2.5, и тогда B получает R2.4 (XL) + R2.7 (M) + R2.5 (M) + R2.6 (XL), а A — R2.1 (M) + R2.2 (M) + R2.3а (XL) + R2.3б (S). Перевод выравнивает полосы. Файлы R2.7 (`FilesPanel.tsx`, `PersonnelFileTab.tsx`, `ChecklistView.tsx` и три их теста) ни одна задача B не трогает. В B R2.7 держали только словари, а R2.7 нужен в них один текст — подпись кнопки «Просмотр». Поэтому:
- ключ `files.preview.view` («Просмотр» / «View») заводит **R2.4** вместе с прочими `files.preview.*`. Его используют R2.5 (действие карточки) и R2.7. Сторож `translationKeys.test.ts` ловит только отсутствующие ключи, а не лишние, поэтому ключ без потребителя до R2.5 его не валит;
- R2.7 пишет `t('files.preview.view', 'Просмотр')` и **словари не правит**. Если ей понадобится ещё один текст — стоп и вопрос контроллеру: ключ добавит ближайшая задача B, правящая словари, а R2.7 до тех пор держит запасной текст вторым аргументом `t()`;
- R2.7 начинается только после коммита R2.4: ей нужны модуль `FilePreview` и ключ. В полосе A она стоит после R2.3б, к этому моменту R2.4 обычно уже закоммичена. Если нет — A ждёт;
- R2.5 больше не ждёт R2.7 (в спеке эта зависимость стояла только из-за очереди словарей). Полоса B — R2.4 → R2.5 → R2.6.

**2. Весь API-слой и типы файлов отдела — в R2.5, не в R2.5 + R2.6.** Урок волны 1: одна задача на общий файл, где это возможно. По спеке `api/fileManager.ts`, `types/fileManager.ts` и `api/__tests__/fileManager.test.ts` правят обе задачи — R2.5 (ссылка, карточка, описание) и R2.6 (шесть функций доступов, §2.6 п.1). План отдаёт R2.5 все функции и типы обоих пунктов:
- функции `listFileShares`, `shareFileWithUsers`, `createFileShareLink`, `revokeFileShare`, `fetchSharedWithMe`, `searchShareRecipients`;
- типы `FileShare`, `ShareUsersResult`, `FileShareLinkCreated`, `SharedWithMeItem`, `ShareRecipient`, `SharedFileOpenResponse`;
- поля `DepartmentFileDetail.can_share: boolean` и `shares: FileShare[]` — сразу обязательные, в форме итогового контракта §2.3 п.11.

Это тонкие обёртки над `api/client.ts`. Их метод, путь и тело заданы таблицей ручек спеки §2.3, и тест их — мок клиента, бэкенд R2.3а для этого не нужен. Код R2.5 полей `can_share`/`shares` **не читает**. Между коммитами R2.5 и R2.3а сервер их ещё не отдаёт, и это ничего не ломает. Моки карточки в тестах R2.5 несут `can_share: false, shares: []`. R2.6 эти три файла не правит, а `fileManager.test.ts` у неё только гоняется. Модуль страницы ссылки `pages/public/sharedFileApi.ts` по-прежнему в R2.6 (свой `fetch`, §2.6 п.1). Тип ответа ссылки он импортирует из `types/fileManager.ts`.

**3. `cc:完了` у R2.5 и R2.6 ставится после проверки в браузере, а не перед коммитом** (как отступление 2 волны 1). У обеих задач в DoD есть проверка контроллера в браузере: R2.5 — спека §2.5 AC-12, R2.6 — §2.6 AC-20. Смотреть её осмысленно только на закоммиченном коде обеих полос:
- фронт стенда — Vite HMR по рабочему дереву, то есть с чужими незакоммиченными правками;
- бэкенд стенда — `./backend:/app` + `runserver` (`docker-compose.test-local.yml:338-342`). Он исполняет и незакоммиченную работу полосы A. Пока модели или сервис R2.3а наполовину готовы, а `hr/0049` не накатана в `co_*`, карточка и ссылка могут ответить 500 или `ImportError`, и AC-12 даст ложный результат.

Поэтому обе проверки идут в одной точке контроллера **К-3** (G-«Точки контроллера»). Она наступает, когда закоммичены R2.1…R2.7, а `git status --porcelain` показывает только `Plans.md`. Коммит R2.5 и R2.6 идёт со статусом `cc:WIP`, после К-3 контроллер ставит `cc:完了 [<коммит>]`. Эта правка `Plans.md` уходит в коммит R2.8. У остальных задач — как в спеке: `cc:完了` перед коммитом. Спека ставила проверку R2.5 сразу после её коммита. Перенос в К-3 меняет только момент проверки, критерии AC-12 и AC-20 прежние. Цена переноса — ошибку R2.5 найдут позже. Её исправление всё равно идёт отдельным коммитом в файлы R2.5 (G-«Точки контроллера»).

**Вопрос владельцу Q-1** (спека §5, экран отзыва для главы и кадровой службы) объём волны не меняет. План идёт по варианту А (по умолчанию): экрана нет. Если до начала R2.6 придёт ответ «Б», сначала правится спека (контракт `GET department-file-shares/departments` и критерии). Потом в план добавляются две задачи: ручка — в полосу A (pytest), экран R2.6б — в полосу B после R2.6. Ручки п.9а при этом не меняются.

---

## Полосы исполнителей

Worktree нет, дерево общее, поэтому полосы разведены **по файлам**: ни один файл (код, тест, словарь, документ, конфиг) не правится обеими полосами. `Plans.md` не правит ни одна полоса — его ведёт контроллер (спека G-15). Тест-файлы «без правок, но гоняются» правкой не считаются.

| Полоса | Задачи (порядок исполнения) | Размер | Почему так |
|---|---|---|---|
| **A** | R2.1 → R2.2 → R2.3а → R2.3б → R2.7 → R2.8 | M + M + XL + S + M + S | Весь бэкенд и весь pytest (спека G-11). Общие файлы бэкенда — `apps/hr/views.py`, `apps/hr/urls.py`, `apps/hr/schemas.py`, `apps/hr/services/department_file_service.py`, `apps/access/self_service.py` — у R2.2 и R2.3а, строго по очереди. R2.7 — фронт, ни одного файла с B не делит (отступление 1). R2.8 (`API.md`, `STRUCTURE.md`, `CLAUDE.md`) — последней |
| **B** | R2.4 → R2.5 → R2.6 | XL + M+ + XL | Цепочка общих файлов фронта: словари `frontend/public/locales/{ru,en}/translation.json` (R2.4, R2.5, R2.6), `pages/DepartmentFiles.tsx`, `pages/departmentFiles/FilePropertiesDialog.tsx` и их тесты (R2.5, R2.6). pytest не запускает |

**Межполосные зависимости и точки контроллера:**
- R2.5 (B) ждёт коммита R2.2 (A). Ей нужен контракт ручек §2.2, закреплённый тестами. В её тестах сервер замокан, а живые ручки нужны контроллеру в К-3.
- R2.6 (B) ждёт коммита R2.3а (A) — контракта ручек доступа и ссылок. R2.3б фронту не нужна.
- R2.6 (B) ждёт ещё точки **К-2** после коммита R2.5: сборка с настоящим подключением `FilePreview` и снимок tsc — база R2.6 (G-10).
- R2.7 (A) ждёт коммита R2.4 (B): модуль `FilePreview` и ключ `files.preview.view`.
- R2.8 (A) ждёт коммита R2.3б и R2.7, точки **К-3** (проверки в браузере R2.5 и R2.6 пройдены, у обеих `cc:完了`) и полной проверки контроллера (Task R2.8, «Перед задачей»).
- R2.4 (B) после пробного замера бандла (Step 1) ждёт точки **К-1**. Контроллер записывает числа в строку R2.4 `Plans.md`, и только потом исполнитель пишет остальные рендеры. При превышении потолков — стоп и вопрос владельцу (спека §2.4 п.7).

Других нет. Точки К-1…К-3 расписаны в Global Constraints, раздел «Точки контроллера».

**Файлы полосы A** (правка или создание; «run» — гоняется без правок):
- R2.1: `backend/apps/media_files/interface.py`, `backend/apps/media_files/services/url_service.py`, `backend/apps/media_files/views.py`, `backend/apps/media_files/tests/test_signed_url_modes.py` (новый); run — `apps/media_files/tests/test_serving_api.py`, `apps/media_files/tests/test_interface.py`, `apps/core/tests/test_app_isolation.py`.
- R2.2: `backend/apps/hr/services/department_file_service.py`, `backend/apps/hr/views.py`, `backend/apps/hr/urls.py`, `backend/apps/hr/schemas.py`, `backend/apps/access/self_service.py`, `backend/apps/hr/tests/test_department_file_links.py` (новый); run — `apps/hr/tests/test_department_files_api.py`, `apps/access/tests/test_gate.py`, `apps/core/tests/test_app_isolation.py`.
- R2.3а: `backend/apps/hr/models.py`, `backend/apps/hr/migrations/0049_department_file_shares.py` (новый), `backend/apps/hr/services/department_file_share_service.py` (новый), `backend/apps/hr/services/department_file_service.py`, `backend/apps/hr/schemas.py`, `backend/apps/hr/views.py`, `backend/apps/hr/views_file_shares.py` (новый), `backend/apps/hr/urls_file_shares.py` (новый), `backend/apps/hr/urls.py`, `backend/apps/access/self_service.py`, `backend/apps/companies/interface.py`, `backend/htqweb/settings/base.py`, `backend/apps/hr/tests/test_department_file_shares.py` (новый), `backend/apps/hr/tests/test_department_file_share_links.py` (новый), `backend/apps/companies/tests/test_login_members.py` (новый); run — `apps/hr/tests/test_department_file_links.py`, `apps/hr/tests/test_department_files_api.py`, `apps/hr/tests/test_share_links_api.py`, `apps/access/tests/test_gate.py`, `apps/core/tests/test_app_isolation.py`, `apps/notifications/tests/test_groups.py`, `apps/notifications/tests/test_links_mirror.py`.
- R2.3б: `backend/htqweb/logmask.py`, `infra/nginx/default.conf`, `infra/logging/grafana-provisioning/alerting/rules.yml`, `backend/apps/hr/tests/test_file_share_nginx.py` (новый), `backend/htqweb/tests/test_logmask.py`, `backend/apps/hr/tests/test_department_file_share_logs.py` (новый); run — `apps/tender/tests/test_portal_access.py`.
- R2.7: `frontend/src/components/files/FilesPanel.tsx`, `frontend/src/features/hr/personnelFile/PersonnelFileTab.tsx`, `frontend/src/features/hr/personnelFile/ChecklistView.tsx`, `frontend/src/components/files/__tests__/FilesPanel.test.tsx`, `frontend/src/features/hr/personnelFile/__tests__/PersonnelFileTab.test.tsx`, `frontend/src/features/hr/personnelFile/__tests__/ChecklistView.test.tsx` (новый); run — `src/features/bpp/core/BppDocumentShell.test.tsx`, `src/features/tender/requests/RequestCardPage.test.tsx`, `src/features/tender/tenders/DeliveryTab.test.tsx`, `src/features/hr/recruitment/__tests__/RecruitmentCardBlocks.test.tsx`, `src/lib/i18n/__tests__/translationKeys.test.ts`, `src/components/hr/__tests__/CardT2SectionDialog.test.tsx`, `src/components/hr/__tests__/EmployeeFormDialog.test.tsx`.
- R2.8: `API.md`, `STRUCTURE.md`, `CLAUDE.md`.

**Файлы полосы B:**
- R2.4: `frontend/src/components/files/FilePreview.tsx` (новый), `frontend/src/components/files/previewKind.ts` (новый), `frontend/src/components/files/preview/PdfView.tsx`, `ImageView.tsx`, `DocxView.tsx`, `SheetView.tsx`, `sheetData.ts`, `TextView.tsx`, `decodeText.ts`, `MediaView.tsx`, `sanitizeRendered.ts` (все новые; других файлов в `preview/` не заводить, спека §2.4 «Файлы»), `frontend/package.json`, `frontend/package-lock.json`, `frontend/scripts/check-bundle-size.mjs` (только если нужен подъём потолка, спека §2.4 п.7), словари; тесты — `frontend/src/components/files/__tests__/FilePreview.test.tsx`, `previewKind.test.ts`, `sanitizeRendered.test.ts`, `sheetData.test.ts`, `decodeText.test.ts` (все новые); run — `src/components/__tests__/RadixLayerStack.test.tsx`, сторож словаря и Т-2. **Временно, без коммита:** одна строка ленивого импорта в `frontend/src/pages/DepartmentFiles.tsx` — только на время замеров Step 1 и Step 10. Она откатывается до сдачи, `git diff --quiet -- frontend/src/pages/DepartmentFiles.tsx` проходит. Это файл R2.5 той же полосы, R2.5 начинает его правку после коммита R2.4, поэтому столкновения нет.
- R2.5: `frontend/src/pages/DepartmentFiles.tsx`, `frontend/src/pages/departmentFiles/FilePropertiesDialog.tsx` (новый), `frontend/src/api/fileManager.ts`, `frontend/src/types/fileManager.ts`, словари; тесты — `frontend/src/pages/__tests__/DepartmentFiles.test.tsx`, `frontend/src/pages/departmentFiles/__tests__/FilePropertiesDialog.test.tsx` (новый), `frontend/src/api/__tests__/fileManager.test.ts` (новый); run — `src/api/__tests__/search.test.ts`, сторож словаря и Т-2.
- R2.6: `frontend/src/pages/DepartmentFiles.tsx`, `frontend/src/pages/departmentFiles/ShareFileDialog.tsx` (новый), `frontend/src/pages/departmentFiles/SharedWithMe.tsx` (новый), `frontend/src/pages/departmentFiles/FilePropertiesDialog.tsx`, `frontend/src/pages/public/SharedFile.tsx` (новый), `frontend/src/pages/public/sharedFileApi.ts` (новый), `frontend/src/app/routing/routeDefinitions.ts`, `frontend/src/app/routing/lazyPages.ts`, `frontend/src/app/routing/bareRoutes.ts` (новый), `frontend/src/app/components/AppShellGate.tsx` (новый), `frontend/src/App.tsx`, `frontend/src/lib/telemetry.ts`, словари; тесты — `frontend/src/pages/departmentFiles/__tests__/ShareFileDialog.test.tsx` (новый), `frontend/src/pages/departmentFiles/__tests__/SharedWithMe.test.tsx` (новый), `frontend/src/pages/public/SharedFile.test.tsx` (новый), `frontend/src/pages/public/sharedFileApi.test.ts` (новый), `frontend/src/app/components/__tests__/AppShellGate.test.tsx` (новый), `frontend/src/lib/telemetry.test.ts`, `frontend/src/pages/__tests__/DepartmentFiles.test.tsx`, `frontend/src/pages/departmentFiles/__tests__/FilePropertiesDialog.test.tsx`; run — `src/api/__tests__/fileManager.test.ts`, `src/lib/ux/uiStyle.test.ts`, `src/components/RequireAuth.test.tsx`, `src/components/__tests__/notificationToast.integration.test.tsx`, `src/components/__tests__/ConferenceNotifier.test.tsx`, `src/pages/public/SupplierTender.test.tsx`, `src/app/routing/routeDefinitions.test.ts`, сторож словаря и Т-2.
- словари (R2.4 → R2.5 → R2.6): `frontend/public/locales/ru/translation.json`, `frontend/public/locales/en/translation.json`.

Пересечений между полосами нет. Сверено по спискам:
- `FilesPanel.tsx` и `FilesPanel.test.tsx` — только A (R2.7). B лишь импортирует из `components/files/`.
- `FilePreview.tsx` и `preview/*` — только B (R2.4). R2.7 их лишь импортирует лениво.
- `api/fileManager.ts` — только B (R2.5). R2.4 и R2.7 лишь импортируют `downloadFileUrl`.
- Словари — только B. Бэкенд, `API.md`, `STRUCTURE.md`, `CLAUDE.md` — только A.

**Общие файлы внутри полосы — какой кусок чей.** Следующая задача начинает правку файла только после коммита предыдущей. Контроллер собирает коммит из файла целиком, поэтому кусок прежней задачи в момент коммита следующей уже закоммичен:

| Файл | Полоса | Первая задача | Вторая задача |
|---|---|---|---|
| `apps/hr/views.py` | A | R2.2: `_no_company_response`, `_department_file_link`, диспетчер `department_file_detail` → `_get_department_file` / `_patch_department_file` / `_delete_department_file` | R2.3а: импорт `audit_from_request` и `audit=audit_from_request(request)` в вызове `file_link` из `_department_file_link`; путь получателя — в сервисе, вьюхи ловят прежние исключения |
| `apps/hr/urls.py` | A | R2.2: пара путей `department-files/<int:file_id>/link` (со слешем и без), до `department-files/<int:file_id>/` | R2.3а: `path("", include(f"{__package__}.urls_file_shares"))` |
| `apps/hr/schemas.py` | A | R2.2: `DepartmentFilePatch` | R2.3а: `DepartmentFileShareCreate` |
| `apps/hr/services/department_file_service.py` | A | R2.2: `StoredFileMissing`, `file_link`, `get_department_file`, `update_department_file`, `mime_type`/`updated_at` в `_to_file_out` | R2.3а: `audit=` у `file_link`, путь держателя `user`-доступа в `file_link` / `get_department_file` (спека §2.3 п.11), `can_share` / `shares` в карточке |
| `apps/access/self_service.py` | A | R2.2: `department_file_detail` → `_get_department_file`, `_patch_department_file`, `_delete_department_file`, `_department_file_link` | R2.3а: семь ключей спеки §2.3 (под таблицей ручек) |
| словари ru/en | B | R2.4: `files.preview.*` (вместе с `files.preview.view`) | R2.5: `files.actions.*`, `files.properties.*`; R2.6: `files.share.*`, `files.sharedWithMe.*`, `files.sharedPage.*`, `files.tabs.*` |
| `pages/DepartmentFiles.tsx` (+ `DepartmentFiles.test.tsx`) | B | R2.5: действия карточки, `FilePreview`, «Свойства», снятие `file_url` (до неё — временная строка R2.4 для замера, откатывается до коммита R2.4) | R2.6: вкладки `?tab=files|shared`, «Поделиться» на карточке, `SharedWithMe` |
| `scripts/check-bundle-size.mjs` | B | R2.4: подъём потолка по итоговому замеру, если он нужен | исправление после К-2 — только отдельным коммитом `fix(files): …` полосы B до старта R2.6 (G-«Точки контроллера») |
| `pages/departmentFiles/FilePropertiesDialog.tsx` (+ тест) | B | R2.5: создание окна | R2.6: блок «Ссылки и доступы» и «Поделиться» по `can_share` |

---

## Global Constraints

Полный текст — спека §1 (G-1…G-21). Здесь — то, что исполнитель проверяет сам, и правила плана.

- **G-1 Вид.** `/bpp`, `/tender`, `/supplier`, `/signoff`, `/contracts` не меняются. `FilesPanel` получает кнопку только по пропу `preview`, по умолчанию выключенному (R2.7). `components/contracts/AgreementDocumentViewer.tsx` и kit (`components/ui/*`, в том числе `dialog.tsx`, `calmDialog.ts`) не правятся.
- **G-2 Изоляция.** Межаппочный доступ — только через `apps.<x>.interface` (сторож `apps/core/tests/test_app_isolation.py`). Новые JWT-ручки — в `apps/access/self_service.py` с причиной `scoped`. Ручка с `auth=None` в реестр не вносится, диспетчер тоже.
- **G-4 Миграция одна** — `hr/0049_department_file_shares`, только expand (две таблицы). Понадобилась другая — стоп и вопрос.
- **G-6 Подмены.** Только `htqweb/fallback.py::fallback(site, value, reason=…, expected=…, exc=…)`, `site` — литерал. Голого `except Exception` с подменой нет.
- **G-7 Тексты.** `t('ключ', 'русский текст по умолчанию')`, ключи — в `ru` и `en`. Словари правит **только полоса B**, по цепочке R2.4 → R2.5 → R2.6. R2.7 (A) словари не трогает (отступление 1).
- **G-9 Зависимости.** Ровно две — `docx-preview` (точная версия, без `^`) и `xlsx` из `https://cdn.sheetjs.com/xlsx-0.20.3/xlsx-0.20.3.tgz`. Ставятся `npm install <pkg> --legacy-peer-deps`, только в R2.4. Пакетов Radix нет. Третья зависимость или недоступный `cdn.sheetjs.com` — стоп и вопрос.
- **G-10 tsc.** `cd frontend && npx tsc --noEmit -p tsconfig.app.json` (не `tsconfig.json`). База на `b64433bf` — 141 ошибка. R2.0 перезамеряет её и сохраняет полный вывод. Исполнитель сверяет **по файлам своей задачи**: `npx tsc --noEmit -p tsconfig.app.json 2>&1 | grep -E '<пути файлов задачи>'` — ошибок не больше, чем в базе этой задачи. Базы: R2.4, R2.5, R2.7 — вывод R2.0 (их файлы до них никто не трогает); R2.6 — вывод точки К-2, снятый контроллером после коммита R2.5 (общие `DepartmentFiles.tsx`, `FilePropertiesDialog.tsx`). Его путь контроллер передаёт исполнителю B вместе с командой старта R2.6.
- **G-11 pytest.** Только полоса A и контроллер: `cd backend && ../.venv/Scripts/python.exe -m pytest <файлы> -q`, Postgres `:55432` (`docker compose -f docker-compose.test-local.yml up -d db`; если Docker Desktop запускается, дождаться `docker info`). Два pytest одновременно не запускать. Замеры числа запросов делаются после прогревочного вызова (кэш `ServiceStatus` 5 с, образец `apps/users/tests/test_interface.py:124-132`).
- **G-12 Git.** Ветки, worktree, `git add/commit/stash/reset/checkout` — нельзя, коммитит контроллер. Сообщение коммита оканчивается строкой `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- **G-13 Известные падения vitest** — ровно то, что замерил R2.0 (список — в его коммите и в строке R2.0). Любое другое падение — своё. Задачи, правящие словари (R2.4, R2.5, R2.6), и R2.7 (она добавляет `t()`) гоняют явно сторож `src/lib/i18n/__tests__/translationKeys.test.ts` и тесты Т-2: `src/components/hr/__tests__/CardT2SectionDialog.test.tsx`, `src/components/hr/__tests__/EmployeeFormDialog.test.tsx`. Т-2 исключены из CI (`frontend/ci-known-failures.txt`).
- **G-15 Проверки в общем дереве.** vitest — **поимённо по тест-файлам задачи** (списки ниже), не каталогом; tsc и eslint — по файлам задачи. Полные tsc / vitest / eslint / `npm run build` / pytest сторожей — у контроллера в точке без чужих незакоммиченных правок (перед R2.8). Коммит задачи контроллер собирает строго по её списку файлов плюс `Plans.md` (`git add <пути>`, не `-A`). Числа, которые надо записать в `Plans.md` (пробный замер R2.4, размеры чанков), исполнитель отдаёт в отчёте контроллеру, сам `Plans.md` не правит. Статусы: `cc:WIP` на старте. `cc:完了` перед коммитом — у всех задач, кроме R2.5 и R2.6: у них `cc:完了` ставится после проверки в браузере (отступление 3).
- **G-16 eslint.** Перед сдачей фронтовой задачи: `cd frontend && npx eslint -c eslint.ci.config.js <файлы задачи, включая тест-файлы>` — **0 ошибок**, новых предупреждений `react-hooks/*` нет. `npm run build` — в R2.0, в R2.4 (Step 1 и Step 10, с временным подключением), в точке К-2 и у контроллера перед R2.8.
- **G-17 Таймеры.** Где тест ждёт задержку и потом ответ замоканного запроса — `vi.useFakeTimers({ shouldAdvanceTime: true })` или `await vi.advanceTimersByTimeAsync(…)` (образец `src/features/bpp/bank/ReconResult.test.tsx:289`). После теста — `vi.useRealTimers()`.
- **G-18…G-21** (секреты ссылок, один 404, только подписанные ссылки на 5 минут, «сначала компания, потом таблицы») — закреплены критериями R2.2 и R2.3а. Исполнитель A перечитывает их перед R2.2.
- **Контекст компании в тестах бэкенда** (спека §2.2, §2.3, ред. 4). Образец — `apps/hr/tests/conftest.py::hr_admin_auth` (`:91-109`): фикстура `company_row` (`backend/conftest.py:167`), заголовок `HTTP_X_HTQ_COMPANY=company_row`, токен `issue_token_pair(user, company_slug=company_row)`. Анонимный клиент — `Client(HTTP_X_HTQ_COMPANY=company_row)`. Образец без компании — только для «без компании» (§2.2 AC-14, §2.3 AC-6б). `test_department_files_api.py` образцом не служит.
- **Точки контроллера.** Их делает **контроллер**, не исполнитель. Шаги помечены «(контроллер)». Проверки в браузере идут на стенде `docker-compose.test-local.yml`, в Chromium на Windows (`--project=chromium`):

  | Точка | Что | Когда | Предусловие | Статус |
  |---|---|---|---|---|
  | **К-1** (R2.4 Step 1а) | пробный замер бандла → числа в строку R2.4 `Plans.md` | после Step 1 R2.4, до Step 2 | в отчёте исполнителя есть оба новых чанка (`xlsx`, `docx-preview`) с размерами; без них замер недействителен | без смены статуса |
  | **К-2** (R2.5 Step 9) | `npm run build` — три потолка `check-bundle-size.mjs` и AC-21 §2.4 уже с настоящим подключением `FilePreview` из R2.5; снимок `npx tsc --noEmit -p tsconfig.app.json > <scratchpad>/tsc-after-r25.txt 2>&1` — база R2.6 (G-10) | после коммита R2.5, до старта R2.6 | у полосы B незакоммиченных правок нет. Сборка, упавшая в файле полосы A, задаче B не засчитывается: контроллер повторяет, когда у A нет незакоммиченных правок фронта | без смены статуса R2.5 (`cc:WIP`) |
  | **К-3** (R2.5 Step 10 + R2.6 Step 13) | браузер: спека §2.5 AC-12 (PDF, картинка, видео, DOCX, XLSX, CSV у коллеги по отделу; «Скачать» — с исходным именем; действия на 390 px) и §2.6 AC-20 (уведомление → `/files?tab=shared&file=…`; адрес ссылки — от строки браузера; «любому» в приватном окне; «только сотрудникам» → «Войти»; протухшая сессия; без оболочки; отзыв; маскирование в логах) | после коммитов R2.1…R2.7, до R2.8 | `git status --porcelain` — только `Plans.md`; стенд пересобран, `migrate_companies` с `hr/0049` выполнен | после прохождения — `cc:完了 [<коммит>]` у R2.5 и R2.6 |

  **К-2 упала на бюджете.** Чаще всего это `totalJS` выше потолка R2.4: замер R2.4 разошёлся с итогом. Тогда до старта R2.6 полоса B правит `check-bundle-size.mjs` отдельным коммитом `fix(files): потолок бандла по итогу R2.5`. Правило подъёма — R2.4 Step 10, жёсткие потолки — прежние. Выше жёстких — стоп и вопрос владельцу (спека §2.4 п.7). Если в `dist/index.html` попал чанк `xlsx` или `docx-preview` (AC-21) — это ошибка импорта R2.5 и `fix(files)` в её файлах.

  **К-3 не прошла.** Контроллер возвращает задачу её полосе. Исправление — только в файлах задачи, которой они принадлежат, отдельным коммитом `fix(<область>): …`, затем повтор К-3 по той части, что падала, и `cc:完了`.

## Review Focus

Полный список — спека §4 (36 пунктов). Каждый закреплён тестом задачи, которой он принадлежит:

1. **Подпись и режим** (спека §4.1) — R2.1 `test_mode_tampering_rejected`, `test_attachment_signature_does_not_open_variant`, `test_owner_jwt_and_public_dl`.
2. **Неотличимые отказы, секрет не утекает, IP и лимиты** (§4.2, 3, 7, 16, 19, 36) — R2.3а `test_all_denials_identical_404`, `test_create_link_returns_path_and_hashes_token`, `test_events_record_real_ip_and_user_agent`, `test_open_limits_*`; R2.3б `test_django_request_log_masks_token`, `test_mask_*`; R2.6 `maskSecretUrl` и `reportClientError`.
3. **Границы и таблица прав, статус человека, найти чтобы отозвать** (§4.4, 18, 22, 23) — R2.2 `test_link_access_matrix`, `test_patch_validation_and_access`; R2.3а `test_list_shares_permissions_table`, `test_revoke_permissions_table`, `test_issued_shares_list`, `test_terminated_employee_cannot_share`.
4. **Время, удаление, деактивация, гонка выдачи** (§4.5, 6, 24) — R2.3а `test_repeat_share_extends_and_never_shortens`, `test_revoked_and_expired_share_closes_access`, `test_inactive_department_share_404`, `test_file_delete_keeps_shares_and_events`, `test_share_locks_file_row_first`; R2.2 `test_inactive_department_all_404`.
5. **Контекст компании** (§4.27) — R2.2 `test_no_company_context_403_before_hr_queries`, R2.3а `test_no_company_context_answers_before_hr_queries`. Без компании — ни одного SQL с `"hr_`.
6. **Постоянное число запросов** (§4.21) — R2.3а `test_share_query_count_constant`, `test_issued_shares_query_count`, `test_share_recipients_not_lost_and_constant_queries`.
7. **Вредные файлы, внешние ресурсы DOCX, порядок асинхронного рендера** (§4.9, 20, 28, 34) — R2.4 `sanitizeRendered.test.ts`, DOCX-тесты `FilePreview.test.tsx`.
8. **Размеры и неизвестный `size`, браузеры без возможностей** (§4.10, 33) — R2.4 `FilePreview.test.tsx`, `decodeText.test.ts`, `sheetData.test.ts`.
9. **Жизненный цикл окна и число выдач** (§4.11, 12) — R2.4 (повтор, «Повторить», плеер), R2.5 (один `fetchDepartmentFileLink` на открытие), R2.6 (`initialUrl` без второй выдачи), R2.7 (каждое открытие — новый `filesApi.link`).
10. **Старая сессия, оболочка, запомненный путь, отказ на повторной выдаче** (§4.17, 25, 32) — R2.6 `sharedFileApi.test.ts`, `SharedFile.test.tsx`, `AppShellGate.test.tsx`.
11. **Чужие экраны не задеты** (§4.13, 29) — R2.7: тесты БЗО, тендера и рекрутинга зелёные без правок, `FilesPanel` без `preview` — прежний DOM, ленивый импорт по исходнику; R2.3а: тесты оргссылок зелёные без правок.
12. **Окно и бандл** (§4.26) — R2.4: одна кнопка закрытия, перекрытие `calm:max-sm:`; пробный замер записан до коммита и содержит оба новых чанка; потолки не выше жёстких; первая загрузка — не больше +20 КБ.
13. **План (не спека): полосы и куски.** Ни один файл не правится обеими полосами. Коммит каждой задачи — ровно её список. R2.7 не трогает словари. R2.6 не трогает `api/fileManager.ts` / `types/fileManager.ts`. В общем файле полосы правка следующей задачи стоит поверх закоммиченного куска предыдущей. Временная строка R2.4 в `DepartmentFiles.tsx` откачена до коммита R2.4. Замеры бандла R2.4 сняты с подключённым `FilePreview`, поэтому они не пустые. Проверки в браузере идут только в К-3, на чистом дереве.
14. **Параллельные правки в общем дереве и правила хуков** (§4.15) — как в волне 1. Падение или рост ошибок tsc в файле соседнего незакоммиченного пункта своему не засчитывается. eslint — по конфигу CI.

---

### Task R2.0: База и фаза R2 (контроллер)

**Lane:** контроллер. **Depends:** —. Спека, таблица Phase R2, строка R2.0.

- [ ] **Step 1: tsc.** `cd frontend && npx tsc --noEmit -p tsconfig.app.json > <scratchpad>/tsc-base-r2.txt 2>&1; grep -c "error TS" <scratchpad>/tsc-base-r2.txt`. Ожидается 141. Полный вывод сохранить для сверки по файлам (G-10).
- [ ] **Step 2: vitest.** `npx vitest run` целиком — поимённый список падающих тестов (записывается то, что есть).
- [ ] **Step 3: eslint.** `npx eslint . -c eslint.ci.config.js` — 0 ошибок.
- [ ] **Step 4: сборка.** `npm run build` проходит, бюджет не превышен. Записать из отчёта `scripts/check-bundle-size.mjs`:
  - `totalJS` и `totalAssets`;
  - входной чанк (`<script type="module" src>` в `dist/index.html`) — имя и размер;
  - сумму входного чанка и всех `<link rel="modulepreload">` того же файла (размеры — из строки `JS Chunks` отчёта, спека R2.0, AC-21 §2.4).
- [ ] **Step 5: Commit** (отдельный, первый в волне, до старта R2.1 и R2.4): `Plans.md` (фаза R2 уже внесена планировщиком; контроллер дописывает числа базы в строку R2.0), `docs/plans/2026-11-30-review-fixes-wave2-spec.md`, `docs/plans/2026-11-30-review-fixes-wave2-plan.md`.
  ```
  docs(plans): волна 2 доработок по ревью — спека, план, фаза R2

  База: tsc <N> ошибок; vitest — падают: <список или «нет»>; eslint 0; build ok,
  totalJS <X> КБ, totalAssets <Y> КБ, первая загрузка <Z> КБ (вход <имя> <W> КБ);
  жёсткие потолки волны: totalJS ≤ 8448 КБ, totalAssets ≤ 11 776 КБ.

  Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
  ```

---

### Task R2.1: Подписанная ссылка с режимом «скачать» (п.7) `[tdd:required]`

**Lane:** A (первая задача полосы). **Depends:** R2.0. Спека §2.1.

**Files:**
- Modify: `backend/apps/media_files/services/url_service.py:31-63` — у `build_file_url(meta, variant, ttl)` новый необязательный параметр `attachment: bool = False`.
- Modify: `backend/apps/media_files/interface.py` — новая `signed_url`, в `__all__` (`:68-72`).
- Modify: `backend/apps/media_files/views.py` — `download_file` (`:298-367`): режим `dl=1`.
- Create test: `backend/apps/media_files/tests/test_signed_url_modes.py`.
- Run-only: `apps/media_files/tests/test_serving_api.py`, `apps/media_files/tests/test_interface.py`, `apps/core/tests/test_app_isolation.py`.
- Не трогать: `get_file_url`, `get_file_links`, `issue_signed_url`, `download_variant` (`views.py:372`), `htqweb/storage/signed_url.py` (формат подписи).

**Interfaces:**
- `signed_url(file_id, *, ttl: int, disposition: str | None = None) -> dict | None`:
  - первая строка — `require_service("media")`;
  - `None` — id не UUID, строки нет или она soft-deleted;
  - `ttl` вне 60…86400 или `disposition` не из `None | "inline" | "attachment"` — `ValueError`;
  - ответ `{"url": str, "exp": int}`. `None` и `"inline"` дают то же, что сегодня `build_file_url(meta, ttl=ttl)`. `"attachment"` у приватного файла даёт `…?sig=<s>&exp=<e>&dl=1`, подпись — по ресурсу `"<uuid>#dl"`; у публичного — голый путь с `?dl=1` без подписи.
- `build_file_url(meta: FileMetadata, variant: str = "original", ttl: int | None = None, *, attachment: bool = False) -> tuple[str, int]`:
  - настоящая сигнатура сегодня — `(meta, variant: str = "original", ttl: int | None = None) -> tuple[str, int]` (`url_service.py:31-32`). Добавляется **только** `attachment` после `*`;
  - умолчания `variant="original"` и `ttl=None` не меняются, на них стоят `issue_signed_url` и `get_file_url`;
  - ресурс подписи: оригинал — `str(meta.id)`, вариант — `f"{meta.id}:{variant}"` (как сейчас), `attachment=True` — `f"{meta.id}#dl"`;
  - `attachment=True` при `variant != "original"` — `ValueError`: у вариантов режима «скачать» нет, и `signed_url` так не зовёт;
  - одна реализация адреса на оба входа, копии логики в `interface.py` нет.
- `download_file`: при `request.GET.get("dl") == "1"` валидна только подпись `"<uuid>#dl"`, а `Content-Disposition` всегда `attachment` (`content_disposition_header(True, …)`, имя — как сейчас). Путь по JWT владельца или `is_elevated` с `?dl=1` тоже отдаёт `attachment`. Другое значение `dl` ведёт себя как его отсутствие.

- [ ] **Step 1:** `docker info` проходит, `docker compose -f docker-compose.test-local.yml up -d db`.
- [ ] **Step 2: Тест `test_signed_url_modes.py`.** Хранилище — подмена, как `_RecordingStorage` + фикстура `fake_storage` + `_make_file` в `apps/media_files/tests/test_serving_api.py:43-142` (скопировать в файл, не импортировать фикстуры из чужого тест-модуля). Владелец — `User` + `issue_token_pair`, как фикстура `owner` там же. Тесты:
  - `test_signed_url_inline_pdf` — приватный PDF, `signed_url(id, ttl=300)`: путь `/api/media/v1/files/<id>`, в запросе `sig` и `exp`, `dl` нет, `abs(exp - time.time() - 300) <= 2` (AC-1);
  - `test_inline_disposition_by_mime` — анонимный GET по ссылке AC-1 → 200, `Content-Disposition` начинается с `inline`; то же для `text/plain` и `image/svg+xml` → `attachment` (AC-2);
  - `test_attachment_url_and_header` — `disposition="attachment"`: в адресе `&dl=1`, анонимный GET → 200, `attachment`, имя `отчёт.pdf` — в `filename*=utf-8''…` (AC-3);
  - `test_mode_tampering_rejected` — из адреса AC-3 убран `&dl=1` → 401; к адресу AC-1 дописан `&dl=1` → 401 (AC-4);
  - `test_attachment_signature_does_not_open_variant` — `GET /files/<id>/thumb_256?sig=<s>&exp=<e>` с подписью AC-3 → 401 (AC-5);
  - `test_expired_signature_both_modes` — `exp` в прошлом (и подмена `time.time`) → 401 для `inline` и `attachment` (AC-6);
  - `test_signed_url_validation` — `pytest.raises(ValueError)` для `ttl=59`, `ttl=86401`, `disposition="download"`; `None` для `"not-a-uuid"`, `uuid4()` без строки и soft-deleted (AC-7);
  - `test_owner_jwt_and_public_dl` — владелец по JWT с `?dl=1` → `attachment`; публичный файл: `signed_url(…, disposition="attachment")["url"]` оканчивается на `?dl=1`, `sig` в нём нет, GET без токена → `attachment` (AC-8);
  - `test_range_by_signed_url` — `HTTP_RANGE="bytes=2-5"` по ссылке AC-1 → 206, `Content-Range: bytes 2-5/10` (AC-9);
  - `test_media_disabled_raises` — `ServiceStatus.objects.update_or_create(app_label="media", defaults={"enabled": False})` → `pytest.raises(ServiceDisabled)` (AC-10);
  - `test_build_file_url_defaults_unchanged` (критерий плана к AC-10) — `build_file_url(meta)` у приватного файла даёт путь без варианта с `sig`/`exp`; `build_file_url(meta, "thumb_256")` проверяется как ресурс `"<uuid>:thumb_256"` (`htqweb.storage.verify`); `build_file_url(meta, "thumb_256", attachment=True)` → `ValueError`.
- [ ] **Step 3: FAIL.** `cd backend && ../.venv/Scripts/python.exe -m pytest apps/media_files/tests/test_signed_url_modes.py -q`.
- [ ] **Step 4: Реализация** по Interfaces.
- [ ] **Step 5: PASS.** Команда Step 3 — зелёная. Затем `../.venv/Scripts/python.exe -m pytest apps/media_files/tests/test_serving_api.py apps/media_files/tests/test_interface.py apps/core/tests/test_app_isolation.py -q` — зелёные без правок (AC-10).
- [ ] **Step 6: Commit** (контроллер, файлы задачи + `Plans.md`):
  ```
  feat(media): signed_url с режимом «скачать» — dl=1 входит в подпись

  Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
  ```

---

### Task R2.2: Ссылка, карточка и описание файла отдела (п.7) `[tdd:required]`

**Lane:** A. **Depends:** R2.1. Спека §2.2, G-19…G-21.

**Files:**
- Modify: `backend/apps/hr/services/department_file_service.py` — `StoredFileMissing`, `file_link`, `get_department_file`, `update_department_file`; `_to_file_out` (`:143-156`) + `mime_type`, `updated_at`; удаление (`:305-310`) не меняется.
- Modify: `backend/apps/hr/views.py` — `_no_company_response(request) -> JsonResponse | None`, `_department_file_link`; `department_file_detail` (`:4133-4141`) становится строгим диспетчером → `_get_department_file`, `_patch_department_file`, `_delete_department_file` (прежнее тело + `except DepartmentNotFound` → 404).
- Modify: `backend/apps/hr/urls.py:488-489` — перед ними пара путей `department-files/<int:file_id>/link/` и без слеша → `views._department_file_link`.
- Modify: `backend/apps/hr/schemas.py` — `DepartmentFilePatch` (`description: str`, `max_length=2000`, `model_config = ConfigDict(extra="forbid")`).
- Modify: `backend/apps/access/self_service.py:347` — вместо `"department_file_detail": "scoped"` четыре ключа `_get_department_file`, `_patch_department_file`, `_delete_department_file`, `_department_file_link`, все `"scoped"`, под тем же комментарием.
- Create test: `backend/apps/hr/tests/test_department_file_links.py`.
- Run-only: `apps/hr/tests/test_department_files_api.py`, `apps/access/tests/test_gate.py`, `apps/core/tests/test_app_isolation.py`.

**Interfaces:**
- `file_link(token, file_id, *, mode) -> {"url", "expires_at"}`: нет строки → `DepartmentFileNotFound`; затем `assert_department_access(token, row.department_id)`; затем `media.signed_url(row.media_file_id, ttl=300, disposition=None | "attachment")`. Ответ `None` от media → `StoredFileMissing`. `expires_at` — ISO-8601 UTC из `exp`.
- `get_department_file(token, file_id) -> dict`: `_to_file_out(row)` + `extension` (без точки, нижний регистр, `""` без расширения), `department_name`, `file_folder_name` (или `None`), `can_edit: True`. Ключей `can_share`/`shares` здесь ещё нет (их добавит R2.3а).
- `update_department_file(token, file_id, *, description) -> dict` — доступ как у удаления; запись строго `row.save(update_fields=["description", "updated_at"])`. Ответ — как у `get_department_file`.
- Порядок ошибок у всех четырёх: нет строки → 404 `Department file not found`; отдел неактивен или удалён → 404 `Department not found`; чужой отдел → 403 `Department access denied`; у ссылки ещё `StoredFileMissing` → 404 `{"detail": "Файл не найден в хранилище"}`.
- `_no_company_response(request)`: при `request.company is None` → `JsonResponse({"detail": "Файлы отдела доступны только на адресе компании", "code": "company_required"}, status=403)`, иначе `None`. Первой строкой зовут `_department_file_link`, `_get_department_file`, `_patch_department_file`. `_delete_department_file` — не зовёт (G-21). `GET …/link?mode=` — `inline` по умолчанию, иное — 422.
- Все новые функции — `api_view(auth="jwt")` без `module=`. Диспетчер — ветвления только по `request.method`, иначе 405.

- [ ] **Step 1: Тест `test_department_file_links.py`** в контексте компании (G-«Контекст компании в тестах»). Файл отдела — как в `test_department_files_api.py` (отдел, карточка сотрудника с `user_id`, `FileMetadata` + `DepartmentFile`), хранилище media — подмена `_FakeStorage` (`test_department_files_api.py:46-70`), чтобы анонимный GET по `url` отдал байты. Ключи ответов — подмножеством (`set(expected) <= set(body)`):
  - `test_link_inline_signed` — `sig=` и `exp=` в `url`, `dl=1` нет; `0 < expires_at - now <= 300 с` (AC-1);
  - `test_link_attachment_end_to_end` — `?mode=attachment` → `dl=1`; анонимный `Client(HTTP_X_HTQ_COMPANY=company_row).get(url)` → 200, `Content-Disposition` начинается с `attachment` (AC-2);
  - `test_link_bad_mode_422` — `?mode=preview` → 422 (AC-3);
  - `test_link_access_matrix` — сотрудник другого отдела → 403 `Department access denied`; `is_elevated` (`is_admin` в токене) → 200; несуществующий id → 404; отдел `is_active=False` → 404 `Department not found` (AC-4);
  - `test_link_stored_file_missing` — `FileMetadata` soft-deleted → 404, `detail == "Файл не найден в хранилище"`; нет `DepartmentFile` → 404 `Department file not found` (AC-5);
  - `test_detail_fields` — `GET department-files/<id>` → поля `_to_file_out` + `mime_type`, `updated_at`, `extension`, `department_name`, `file_folder_name`, `can_edit is True`; файл в корне → `file_folder_name is None`; `report.final.pdf` → `"pdf"`, `README` → `""` (AC-6);
  - `test_patch_description_bumps_updated_at` — сначала `DepartmentFile.objects.filter(pk=…).update(updated_at=<минус час>)`, затем `PATCH {"description": "новое"}` → 200; описание в ответе и в базе новое, `updated_at` в базе больше прежнего; `name`, `file_size`, `created_at` не изменились (AC-7);
  - `test_patch_validation_and_access` — 2001 символ → 422; `{"name": "x"}` → 422; чужой отдел → 403 (AC-8);
  - `test_delete_and_put` — `DELETE` → 204; `PUT` → 405 (AC-9);
  - `test_list_has_mime_and_updated_at` — `GET department-files/?folder=` — в элементах `mime_type` и `updated_at`, прежние ключи и значения на месте (AC-10);
  - `test_inactive_department_all_404` — отдел `is_active=False`: `GET`, `PATCH`, `DELETE department-files/<id>` и `…/link` → 404 `Department not found`, ни одного 500, строка после `DELETE` на месте (AC-13);
  - `test_no_company_context_403_before_hr_queries` — без заголовка, токен `issue_token_pair(user)`; прогрев `ServiceStatus`; для `GET …/link`, `GET department-files/<id>`, `PATCH department-files/<id>` → 403 с телом ровно `{"detail": "Файлы отдела доступны только на адресе компании", "code": "company_required"}`; в `CaptureQueriesContext` каждого ответа нет SQL с подстрокой `"hr_`; описание в базе прежнее; `DELETE` в том же контексте → 204 (AC-14).
- [ ] **Step 2: FAIL.** `cd backend && ../.venv/Scripts/python.exe -m pytest apps/hr/tests/test_department_file_links.py -q`.
- [ ] **Step 3: Реализация** по Interfaces и Files.
- [ ] **Step 4: PASS.** Команда Step 2 — зелёная. Затем `../.venv/Scripts/python.exe -m pytest apps/hr/tests/test_department_files_api.py apps/access/tests/test_gate.py apps/core/tests/test_app_isolation.py -q` — зелёные без правок (AC-9, AC-11, AC-12; устаревшей записи `department_file_detail` в реестре нет).
- [ ] **Step 5: Commit:**
  ```
  feat(hr): ссылка, карточка и описание файла отдела

  GET department-files/<id>/link (подпись на 5 минут, mode=inline|attachment),
  GET/PATCH department-files/<id>, mime_type и updated_at в выдаче; у файла
  неактивного отдела — 404 вместо 500; без компании — 403 company_required.

  Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
  ```

---

### Task R2.3а: «Поделиться» — доступ сотруднику и ссылка, контракт (п.7б) `[tdd:required]`

**Lane:** A. **Depends:** R2.2. Спека §2.3 п.1–13а, таблица ручек, AC-1…AC-28, AC-30, AC-33.

**Files:**
- Modify: `backend/apps/hr/models.py` — `DepartmentFileShare`, `DepartmentFileShareEvent` (спека §2.3 п.1–2: поля, `SET_NULL` у `file` со снимками `file_name` и `department_id`, `PROTECT` у `share`, ограничения `kind`/`audience`/согласованности, индексы `(user_id, kind)` и `(share, occurred_at)`).
- Create: `backend/apps/hr/migrations/0049_department_file_shares.py` (`makemigrations hr`, две таблицы, без data-шага).
- Create: `backend/apps/hr/services/department_file_share_service.py`.
- Modify: `backend/apps/hr/services/department_file_service.py`, `backend/apps/hr/views.py`, `backend/apps/hr/urls.py`, `backend/apps/hr/schemas.py`, `backend/apps/access/self_service.py` — куски R2.3а из таблицы «Общие файлы внутри полосы».
- Create: `backend/apps/hr/views_file_shares.py`, `backend/apps/hr/urls_file_shares.py` (импорт строго `from . import views_file_shares as views`, ссылки `views.<имя>`, обе записи каждого пути).
- Modify: `backend/apps/companies/interface.py` — `login_members(slug)` рядом с `active_member_ids` (`:312-340`).
- Modify: `backend/htqweb/settings/base.py` — `HR_FILE_SHARE_OPEN_LIMIT = int(os.environ.get("HR_FILE_SHARE_OPEN_LIMIT", "60"))` (или принятый там помощник env).
- Create tests: `backend/apps/hr/tests/test_department_file_shares.py`, `backend/apps/hr/tests/test_department_file_share_links.py`, `backend/apps/companies/tests/test_login_members.py`.
- Run-only: `apps/hr/tests/test_department_file_links.py`, `apps/hr/tests/test_department_files_api.py`, `apps/hr/tests/test_share_links_api.py`, `apps/access/tests/test_gate.py`, `apps/core/tests/test_app_isolation.py`, `apps/notifications/tests/test_groups.py`, `apps/notifications/tests/test_links_mirror.py`.
- Не трогать: `views._share_link_public_url`, `share_link_service.py` (в том числе `_client_ip`), `notifications/services/groups.py`, `links.PATHS`, `frontend/src/api/tasks.ts`.

**Interfaces** (полный контракт — спека §2.3; здесь сигнатуры и узкие места):
- Сервис доступа:
  - `audit_from_request(request) -> {"ip": X-Real-IP или REMOTE_ADDR, обрезка до 45, "user_agent": HTTP_USER_AGENT[:1024] или None}`. `X-Forwarded-For` не читается.
  - `assert_can_share(token, department_id)`: сначала `assert_department_access`, затем `is_elevated` или `employee_for_user(token).status == EmployeeStatus.ACTIVE`, иначе 403 «Делиться файлами может только действующий сотрудник отдела».
  - `share_with_users(token, file_id, *, user_ids, expires_in_days=7, audit=None) -> {"shares", "notified"}`: `transaction.atomic()`; первый запрос после проверок — `DepartmentFile.objects.select_for_update().get(pk=file_id)`; действующие доступы получателей — одна выборка; продление — один `update` с `expires_at=max(…)` (только `expires_at__lt=<новый>`); новые строки и события — по одному `bulk_create`; одно `notify(...)` новым получателям (поля — спека §2.3 п.5), без своей точки сохранения, `except ServiceDisabled` → `fallback("hr.file_shares.notify_disabled", None, reason=…, expected=True, exc=exc)`. Получатели проверяются по `{m["user_id"] for m in companies.login_members(slug)}` одним вызовом.
  - `create_link(token, file_id, *, audience, expires_in_days=7, confirm_external=False, audit=None)` → строка доступа + сырой `token` + `path = "/s/f/" + token`. Токен — `secrets.token_urlsafe(32)`, в базе — `sha256` hex. Ключа `url` нет.
  - `list_shares(token, file_id)`, `list_issued_shares(token, *, created_by_me, department_id)`, `revoke_share(token, share_id, *, audit=None)` — права по таблице спеки §2.3 п.7. «Глава» — `_is_department_head` с условиями `manager__is_deleted=False, manager__status=ACTIVE`. «Кадровая служба» — `access.interface.permission_level(token, "hr", slug) == "admin"` и `NodeAccess(token, slug).can_see_department(<отдел>)`.
  - `shared_with_me(token)`, `share_recipients(token, q, limit=10)` (через `login_members`, без второго `get_users_brief`).
  - **Способ импорта соседей** — от него зависят цели подмены в тестах. Сервис держит **модули**, а не имена: `from apps.notifications import interface as notifications_interface` и `from apps.companies import interface as companies_interface`. Вызовы — `notifications_interface.notify(...)` и `companies_interface.login_members(...)`. `from apps.notifications.interface import notify` и подобные импорты по имени запрещены. При них `monkeypatch.setattr("apps.notifications.interface.notify", …)` вызова не перехватит, а тест на «не вызван» пройдёт вхолостую. Имени `get_users_brief` в сервисе нет вовсе: ни импорта, ни вызова.
  - `login_members` пользуется `membership_service.list_memberships`. Тот держит **свою** копию имени (`from apps.users.interface import get_users_brief`, `membership_service.py:26`) и зовёт её ровно один раз на вызов (`:129`). Это и есть единственный разрешённый `get_users_brief` на запрос поиска.
  - `open_link(request, raw_token, *, mode, anonymous)`: первый шаг — `request.company is None` → 404 G-19; лимит `ratelimit.hit("hr_file_share_open_ip" | "hr_file_share_open_user", …, limit=max(1, int(settings.HR_FILE_SHARE_OPEN_LIMIT)), window=3600)`; отказы — один 404 и `logger.warning("share_link_denied action=file_%s ip=%s", reason, ip)`.
  - «Сейчас» везде — `timezone.now()` через атрибут модуля; `Now()` базы в фильтрах срока нет.
- `department_file_service`: `file_link(..., audit=None)` и `get_department_file` пускают держателя действующего `user`-доступа по порядку спеки §2.3 п.11 (неактивный отдел → 404 без пробы получателя). Выдача ссылки получателю пишет `opened` и `download_count = F("download_count") + 1` на строке с наибольшим `expires_at`, затем `id`. Карточка: `can_share`, `shares` для вызывающего с папкой; `false` / `[]` у получателя. **Циклический импорт:** share-сервис импортирует `department_file_service` на уровне модуля, а `department_file_service` импортирует share-сервис только внутри функций.
- `companies.interface.login_members(slug) -> list[dict]` — строки `list_memberships(company)` с `is_active and login_allowed`, ключи ровно `user_id`, `username`, `full_name`, `email`, по возрастанию `user_id`. Неизвестная компания — `[]`. Без кэша.
- Ручки — таблица спеки §2.3. Шесть JWT-ручек первой строкой зовут `from .views import _no_company_response`. `shared_file_by_token` и `public_shared_file` отвечают готовым `JsonResponse` с `Cache-Control: no-store`, `X-Robots-Tag: noindex, nofollow`, `Referrer-Policy: no-referrer` (200, 404, 422, 429). `shared_file_by_token` дополнительно проверяет `companies.user_may_enter_company(user_id, slug)` → 404. Тело `POST …/shares` — `DepartmentFileShareCreate` (`extra="forbid"`, поля сверяются с `kind`).
- Реестр `SELF_SERVICE["hr"]` — ровно семь новых ключей (`department_file_share_recipients`, `department_files_shared_with_me`, `_list_file_shares`, `_create_file_share`, `department_file_shares_list`, `department_file_share_revoke`, `shared_file_by_token`), без диспетчера `department_file_shares` и без `public_shared_file`.

Шаги (тесты пишутся порциями по слоям, каждая порция — FAIL → реализация → PASS):

- [ ] **Step 1: `test_login_members.py`** (AC-25б, часть про интерфейс): `test_login_members_keys_and_filter` — член со входом и действующей учёткой в ответе с ключами ровно `{"user_id", "username", "full_name", "email"}`; без входа (`login_allowed=False`), с выключенной учёткой, не член — нет; `test_login_members_sorted_and_unknown_company` — порядок по `user_id`, `login_members("no-such") == []`. FAIL → `login_members` → PASS: `cd backend && ../.venv/Scripts/python.exe -m pytest apps/companies/tests/test_login_members.py -q`.
- [ ] **Step 2: Модели и миграция.** Модели по спеке §2.3 п.1–2, затем `DJANGO_SETTINGS_MODULE=htqweb.settings.test ../.venv/Scripts/python.exe manage.py makemigrations hr --name department_file_shares`. В `test_department_file_shares.py`:
  - `test_migration_0049_only_two_tables` — `call_command("makemigrations", "hr", "--check", "--dry-run")` не поднимает `SystemExit`; операции `0049` — только `CreateModel` двух моделей (плюс их индексы и ограничения) (AC-26);
  - `test_share_constraints` — `kind="user"` без `user_id` и `kind="link"` без `token_hash` → `IntegrityError` (по `transaction.atomic()` на каждый) (AC-27).
- [ ] **Step 3: Выдача сотруднику** — тесты `test_department_file_shares.py`:
  - `test_share_with_user_creates_share_and_notifies` — 201; строка `kind=user`, `user_id=B`, `expires_at ≈ now+7д`; событие `created`; `notify` вызван один раз. Подмена — `monkeypatch.setattr("apps.notifications.interface.notify", spy)`; она перехватывает вызов, потому что сервис зовёт `notifications_interface.notify` через атрибут модуля (Interfaces). Положительная проверка «вызван один раз» заодно ловит импорт по имени: при нём шпион не вызван и тест красный. Вызов идёт с `event="hr.file_shared"`, `recipients=[B]`, `url=f"/files?tab=shared&file={id}"`, `company_slug=company_row` (AC-1);
  - `test_repeat_share_extends_and_never_shortens` — повтор на 30 дней → одна строка, `≈ now+30`, `extended`, `notify` больше не вызван; коллега D на 7 дней → по-прежнему `≈ now+30`, автор прежний, `extended` с `actor_user_id=D`; D на 90 → `≈ now+90`, автор прежний (AC-2);
  - `test_share_rejects_self_outsiders_and_bad_sizes` — себя → 422; C (не член, `login_allowed=False`, член с `is_active=False`) → 422 и `str(C)` в `detail`; `[]` и 51 id → 422 (AC-3);
  - `test_share_query_count_constant[refused|new|extend|mixed]` — `CaptureQueriesContext` после прогрева, `notify` замокан; пары 1 / 50 (отказ, новые, продления) и 2 / 50 (смесь) — равное число запросов внутри пары (AC-3);
  - `test_share_expiry_bounds` — 0 и 91 → 422; без поля → 7 дней (AC-4);
  - `test_share_survives_disabled_notifications` — `ServiceStatus(app_label="notifications", enabled=False)` → 201, строка есть, исключения нет (strict-режим тестов) (AC-5);
  - `test_share_forbidden_for_other_department_and_recipient` — чужой отдел → 403 `Department access denied`; получатель выдаёт дальше → 403 (AC-6);
  - `test_terminated_employee_cannot_share[terminated|suspended|pending]` — `POST` обоих видов и `share-recipients?q=ив` → 403 с текстом спеки §2.3 п.3, строк и событий не прибавилось; `is_elevated` без карточки → 201; карточка уволенного — `can_share is False`, `can_edit is True`; `…/link` уволенного → 200 (AC-6а);
  - `test_share_locks_file_row_first` — в `CaptureQueriesContext` успешной выдачи есть `SELECT … FROM "hr_departmentfile" … FOR UPDATE`, и его индекс меньше индекса выборки из `hr_departmentfileshare` и `INSERT INTO "hr_departmentfileshare"`; две выдачи подряд одному → одна действующая строка (`created`, затем `extended`); `…/link` получателя прибавляет `download_count` этой строке (AC-33).
- [ ] **Step 4: Получатель и карточка:**
  - `test_shared_with_me_lists_active_user_shares` — поля спеки §2.3 п.10 (AC-7);
  - `test_recipient_link_logs_opened_and_counts` — `…/link` у B → 200, `opened`, `actor_user_id=B`, `reason="inline"`, `download_count == 1`; `mode=attachment` → `2` (AC-8);
  - `test_detail_contract_for_recipient_and_member` — B: `can_edit False`, `can_share False`, `shares == []`, `PATCH`/`DELETE` → 403; сотрудник и `is_elevated`: `can_edit/can_share True`, `shares` с `can_revoke` (`True` у своих строк, `False` у чужих для коллеги); в элементах `GET department-files/?folder=` ключа `can_share` нет (AC-9);
  - `test_revoked_and_expired_share_closes_access[revoked|expired_by_patch|expired_by_update]` — строка пропала из «Мне поделились»; `…/link` и `GET department-files/<id>` → 403 `Department access denied`. Истечение — подменой `django.utils.timezone.now` и записью `expires_at` в прошлое через `update()` (AC-10);
  - `test_deleted_file_share_404` — файл удалён: строки нет в «Мне поделились», `…/link` → 404 `Department file not found` (AC-10а);
  - `test_inactive_department_share_404` — отдел деактивирован: строки нет; `…/link` и `GET department-files/<id>` у B → 404 `Department not found`; событий `opened` не прибавилось (AC-10б).
- [ ] **Step 5: Права на список и отзыв, список выдач:**
  - `test_list_shares_permissions_table[...]` — 200: сотрудник отдела, глава вне папки, кадровая служба «вся компания» вне отдела, кадровая служба с областью «отдел» этого отдела. 403: автор без папки, получатель, сотрудник другого отдела, уволенный глава, удалённый глава, кадровик с областью другого отдела. Кадровая служба — `RoleAssignment` роли `hr-lead` с `ScopeKind.COMPANY` / `ScopeKind.DEPARTMENT` напрямую. В строках нет ключей `token` / `token_hash`; `can_revoke` — `True` у автора, главы, `hr:admin`, `False` у коллеги (AC-14);
  - `test_revoke_by_author_once` — 204, `revoked`, `revoked_by_user_id`; повтор → 204 без второго события (AC-23);
  - `test_revoke_permissions_table[...]` — 204: глава вне папки, кадровая служба «вся компания», автор без папки, `is_elevated`. 403: коллега-не-автор. 404 `Share not found` (тело равно ответу на несуществующий `share_id`): получатель, сотрудник другого отдела, уволенный глава, удалённый глава, кадровик другой области; событий `revoked` у них нет (AC-24);
  - `test_revoke_deleted_file_and_inactive_department` — 204, `revoked` записан (AC-24а);
  - `test_issued_shares_list[...]` — `?created_by=me` автора без папки → 200 со всеми его выдачами (`file_id`, `file_name`, `can_revoke True`), отзыв по `share_id` → 204; `?department_id=` у главы вне папки и кадровой службы вне отдела → 200, строки только этого отдела; сотрудник другого отдела и уволенный глава → 403; без параметров, оба, `created_by=other`, `department_id=abc` → 422; несуществующий отдел → 404; нет `token` / `token_hash`; отозванных и истёкших нет (AC-24б);
  - `test_issued_shares_query_count` — 1 и 20 строк → одинаковое число запросов (AC-24б).
- [ ] **Step 6: Поиск получателей, IP, сторожа, удаление:**
  - `test_share_recipients_search` — `q` из одного символа и `limit=21` → 422; только участники со входом и действующей учёткой, без вызывающего, не больше `limit`; совпадение без регистра по имени, логину и почте; без отдела → 403 (AC-25);
  - `test_share_recipients_not_lost_and_constant_queries` — 600 «Иванов» вне компании + 3 в ней → `q="иван"` отдаёт три; запросов одинаково при 3 и 30 участниках (AC-25а). Для AC-25б — два счётчика-обёртки над настоящей функцией: `monkeypatch.setattr("apps.users.interface.get_users_brief", counting(orig))` и `monkeypatch.setattr("apps.companies.services.membership_service.get_users_brief", counting(orig))`. Так счётчики видят и копию имени в `membership_service`. На один `GET share-recipients?q=иван` проверяется:
    - сумма вызовов обоих счётчиков **ровно 1** — это вызов внутри `list_memberships`;
    - у счётчика `apps.users.interface` — 0;
    - по исходнику `department_file_share_service.py` не содержит подстроки `get_users_brief` и строк `from apps.notifications.interface import` / `from apps.companies.interface import`.

    Тест с нулём при любом коде (подмена только атрибута interface) не принимается (AC-25б);
  - `test_events_record_real_ip_and_user_agent[created_user|created_link|extended|opened_recipient|opened_jwt|opened_anon|denied|revoked]` — запросы с `HTTP_X_REAL_IP="10.1.2.3"`, `HTTP_X_FORWARDED_FOR="6.6.6.6"`, `HTTP_USER_AGENT="pytest-UA/1"` → у нового события `ip == "10.1.2.3"`, `user_agent == "pytest-UA/1"`; без `X-Real-IP` → `"127.0.0.1"`, не `6.6.6.6` (AC-11);
  - `test_long_user_agent_truncated`, `test_code_call_without_audit_writes_nulls` — UA 2000 символов → 1024; `share_with_users(...)` без `audit` → `ip is None`, `user_agent is None` (AC-11);
  - `test_no_company_context_answers_before_hr_queries[9 ручек]` — без заголовка и claim: семь JWT-вызовов спеки AC-6б → 403 `company_required`; `GET shared-files/<token>` и анонимный `GET public/files/<token>` → 404 с телом и тремя заголовками AC-17; у всех девяти в `CaptureQueriesContext` нет SQL с `"hr_`; строк, событий, `notify`, записей `share_link_denied` не прибавилось, `revoked_at` прежний; с компанией и claim — 201 / 200 / 204 (AC-6б);
  - `test_registry_and_notification_group` — семь ключей в `SELF_SERVICE["hr"]` со значением `"scoped"`, `department_file_shares` и `public_shared_file` там нет; `group_of("hr.file_shared", "hr_department_file") == "hr"` (AC-28);
  - `test_file_delete_keeps_shares_and_events` — `DELETE department-files/<id>` → 204; строки доступа и события на месте, `file_id is None`, `file_name` сохранён (AC-30).
- [ ] **Step 7: Ссылка — `test_department_file_share_links.py`:**
  - `test_create_link_returns_path_and_hashes_token[default|public_base_url|evil_hosts]` — 201, `len(token) == 43`, `path == "/s/f/" + token`, `"url" not in body`, `not path.startswith(("http:", "https:", "//"))`; то же с `override_settings(PUBLIC_BASE_URL="https://htq.group")` и с `HTTP_HOST="backend-web:8000"`, `HTTP_X_FORWARDED_HOST="evil.example"`; `token_hash == sha256(token).hexdigest()`; сырой токен не встречается ни в одном поле строк обеих таблиц (AC-12);
  - `test_anyone_link_requires_confirm_external` — без поля и `false` → 422; `true` → 201 (AC-13);
  - `test_jwt_open_link[members|anyone]` — сотрудник компании не из отдела → 200, `link.url` с `sig=`, `shared_by_name` есть, `opened` с `actor_user_id` (AC-15);
  - `test_anonymous_open_anyone_link` — 200, `company_name` есть, `shared_by_name` нет, `opened` с `actor_user_id is None` (AC-16);
  - `test_all_denials_identical_404` — неизвестный токен, отозванная, истёкшая, удалённый файл, неактивный отдел, `members` анонимно, без заголовка компании: статус 404, `response.content` и тройка заголовков побайтно равны у всех семи (AC-17);
  - `test_denials_write_event_and_log` — `denied` с `reason` `revoked` / `expired` / `file_gone` / `department_gone` / `audience`; неизвестный токен события не пишет; в `caplog` у каждого отказа есть `share_link_denied` (AC-18);
  - `test_mode_attachment_and_invalid` — `?mode=attachment` на обеих ручках → `dl=1` в `link.url`; `?mode=x` → 422 (AC-19);
  - `test_revoked_membership_jwt_404` — членство удалено, токен жив → 404 (AC-20);
  - `test_open_limits_ip_and_user` — `override_settings(HR_FILE_SHARE_OPEN_LIMIT=2)`, `cache.clear()`: анонимно — третий с того же `X-Real-IP` → 429, `int(Retry-After) >= 1`, `code == "rate_limited"`, с другого IP → 200; JWT — два пользователя с одного IP по два запроса → 200, третий первого → 429, второй после этого → 200 (AC-21);
  - `test_open_limit_below_one_works_as_one[0|-5]` — на обеих ручках первый 200, второй 429, ни одного 500 (AC-21);
  - `test_link_responses_carry_secret_headers[200|404|422|429]` — обе ручки: `Cache-Control: no-store`, `X-Robots-Tag: noindex, nofollow`, ровно одно значение `Referrer-Policy: no-referrer` (AC-22);
  - `test_gate_exceptions` — архивная компания: анонимно и по JWT у не-суперпользователя → 404 `{"detail": "Компания не найдена"}`, событий и `share_link_denied` нет; claim другой компании → 403 `Forbidden`; без токена → 401 (AC-22а).
- [ ] **Step 8: FAIL → реализация → PASS** по порциям Step 3–7. Команда: `cd backend && ../.venv/Scripts/python.exe -m pytest apps/hr/tests/test_department_file_shares.py apps/hr/tests/test_department_file_share_links.py apps/companies/tests/test_login_members.py -q`.
- [ ] **Step 9: Run-only.** Отдельными запусками, не параллельно: `../.venv/Scripts/python.exe -m pytest apps/hr/tests/test_department_file_links.py apps/hr/tests/test_department_files_api.py apps/hr/tests/test_share_links_api.py -q` (R2.2 и оргссылки зелёные без правок, AC-12, AC-28), затем `../.venv/Scripts/python.exe -m pytest apps/access/tests/test_gate.py apps/core/tests/test_app_isolation.py apps/notifications/tests/test_groups.py apps/notifications/tests/test_links_mirror.py -q` (AC-28).
- [ ] **Step 10:** `DJANGO_SETTINGS_MODULE=htqweb.settings.test ../.venv/Scripts/python.exe manage.py makemigrations --check --dry-run` — «No changes detected» (AC-26).
- [ ] **Step 11: Commit:**
  ```
  feat(hr): «Поделиться» файлом отдела — доступ сотруднику и ссылка

  DepartmentFileShare + журнал событий (hr/0049, expand), выдача под
  select_for_update, срок только растёт, уведомление hr.file_shared; ссылка —
  path без хоста, в базе только sha256; один 404 на все отказы, лимит открытий
  по пользователю и по IP; companies.interface.login_members.

  Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
  ```

---

### Task R2.3б: Токен ссылки в журналах — logmask, nginx, правило алерта (п.7б) `[tdd:required]`

**Lane:** A. **Depends:** R2.3а. Спека §2.3 п.14–19, AC-29, AC-31, AC-32, AC-34.

**Files:**
- Modify: `backend/htqweb/logmask.py:20` — `_SECRET_PATH` с альтернативой `(/supplier/|/s/f/|/shared-files/|/public/files/)[^/\s?#"']+`; `mask()` и фильтр прежние; докстринг называет новые пути.
- Modify: `infra/nginx/default.conf` — три шаблона в `map $request_uri $tender_portal_uri` (`:52-76`); `location ^~ /s/f/` (по образцу `/supplier/`, `:250-259`, + `X-Robots-Tag`, `Cache-Control "no-store"`, три серверных и два ужесточённых заголовка, все с `always`); `location ^~ /api/hr/v1/public/files/` (зона `api_public`, `burst=5 nodelay`, `limit_req_status 429`); `location ^~ /api/hr/v1/shared-files/` (зона `api_general`, `burst=20 nodelay`, `limit_req_status 429`). У обеих API-локаций своих `add_header` нет.
- Modify: `infra/logging/grafana-provisioning/alerting/rules.yml:1846-1888` — комментарий, `title`, `annotations.summary`, `description` правила `htqweb-share-link-probing`; `uid`, выражение, порог, `for` прежние.
- Create tests: `backend/apps/hr/tests/test_file_share_nginx.py`, `backend/apps/hr/tests/test_department_file_share_logs.py`; Modify: `backend/htqweb/tests/test_logmask.py`.
- Run-only: `apps/tender/tests/test_portal_access.py`.

- [ ] **Step 1: `test_logmask.py` (дописать):** `test_mask_file_share_paths[...]` — `mask()` даёт `***` вместо токена в `/s/f/<t>`, `/s/f/<t>?x=1`, `/api/hr/v1/shared-files/<t>`, `/api/hr/v1/public/files/<t>`, `/api/tender/v1/supplier/<t>/offer`; `test_mask_leaves_neighbours[...]` — без изменений `/api/hr/v1/department-files/shared-with-me`, `/api/hr/v1/department-files/12/shares`, `/api/hr/v1/public/org/abc`, `/docs/f/x` (AC-31).
- [ ] **Step 2: `test_department_file_share_logs.py`:** `test_django_request_log_masks_token[anon_404|jwt_422|jwt_429]` — `caplog.at_level(logging.WARNING, logger="django.request")`; ни одна запись `caplog.records` (`getMessage()` и `args`) не содержит сырого токена; запись `django.request` содержит `/public/files/***` или `/shared-files/***` (AC-32). Фильтр стоит на логгере через `LOGGING` (`settings/base.py:341-356`). Если `caplog` его не проходит, проверять через `logging.getLogger("django.request").filters` — способ выбирает исполнитель, критерий прежний.
- [ ] **Step 3: `test_file_share_nginx.py`** (читает файлы текстом; нет файла — `pytest.skip`, как `test_links_mirror.py`). Блок `location` вырезается от заголовка до парной `}`:
  - `test_nginx_shared_file_locations` — проверки AC-29 по трём блокам и `map` (`try_files /index.html`, `access_log … tender_portal`, заголовки и их значения, `zone=api_public` / `zone=api_general`, `limit_req_status 429`, `proxy_set_header X-Real-IP $remote_addr`, `X-HTQ-Company $company`, в API-блоках ни одной строки `add_header`, три новых шаблона в `map`) (AC-29);
  - `test_share_link_probing_rule_mentions_files` — у блока `uid: htqweb-share-link-probing`: `title` содержит «файлы отдела», `summary` — «файлов отдела», `description` — `/s/f/`; выражение `|= "share_link_denied"`, `params: [20]`, `for: 5m` (AC-34).
- [ ] **Step 4: FAIL.** `cd backend && ../.venv/Scripts/python.exe -m pytest htqweb/tests/test_logmask.py apps/hr/tests/test_department_file_share_logs.py apps/hr/tests/test_file_share_nginx.py -q`.
- [ ] **Step 5: Реализация** по Files.
- [ ] **Step 6: PASS.** Команда Step 4 — зелёная; затем `../.venv/Scripts/python.exe -m pytest apps/tender/tests/test_portal_access.py -q` — зелёный (маскирование портала поставщика не сломано).
- [ ] **Step 7: Commit:**
  ```
  feat(infra): токен ссылки на файл отдела маскируется в логах и nginx

  logmask и map $tender_portal_uri знают /s/f/, shared-files, public/files;
  location /s/f/ и две API-локации с лимитами; правило htqweb-share-link-probing
  называет ссылки файлов отдела.

  Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
  ```
- [ ] **Step 8 (контроллер, после коммита, до R2.8):** `./scripts/check-monitoring-config.sh` проходит (Grafana с настоящим provisioning). Конфиг nginx на синтаксис — `docker run --rm -v "$PWD/infra/nginx/default.conf:/etc/nginx/conf.d/default.conf:ro" nginx:<версия стенда> nginx -t`, если образ на машине есть; нет — запись «не проверено» в отчёте волны.

---

### Task R2.4: Общий предпросмотр `FilePreview` (п.7а) `[tdd:required]`

**Lane:** B (голова цепочки B). **Depends:** R2.0. Спека §2.4.

**Files:**
- Create: `frontend/src/components/files/FilePreview.tsx`, `frontend/src/components/files/previewKind.ts`, `frontend/src/components/files/preview/{PdfView.tsx, ImageView.tsx, DocxView.tsx, SheetView.tsx, sheetData.ts, TextView.tsx, decodeText.ts, MediaView.tsx, sanitizeRendered.ts}`.
- Modify: `frontend/package.json`, `frontend/package-lock.json` (только `docx-preview`, `xlsx` и их зависимости, в том числе `jszip`); `frontend/scripts/check-bundle-size.mjs` — только если по итоговому замеру нужен подъём `totalJS`/`totalAssets` (спека §2.4 п.7, со строкой истории).
- Modify: словари ru/en — поддерево `files.preview.*`, **в том числе `files.preview.view`** («Просмотр» / «View») для R2.5 и R2.7 (отступление 1).
- Create tests: `frontend/src/components/files/__tests__/{FilePreview.test.tsx, previewKind.test.ts, sanitizeRendered.test.ts, sheetData.test.ts, decodeText.test.ts}`.
- Run-only: `src/components/__tests__/RadixLayerStack.test.tsx`, `src/lib/i18n/__tests__/translationKeys.test.ts`, `src/components/hr/__tests__/CardT2SectionDialog.test.tsx`, `src/components/hr/__tests__/EmployeeFormDialog.test.tsx`.
- Temporary (не в коммит): `frontend/src/pages/DepartmentFiles.tsx` — одна строка `// R2.4-TEMP` на время Step 1…Step 10, откат в Step 10а.
- Не трогать: `components/ui/dialog.tsx`, `components/ui/calmDialog.ts`, `components/contracts/AgreementDocumentViewer.tsx`, `api/fileManager.ts` (из него только импорт `downloadFileUrl`).

**Interfaces:**
- `FilePreview.tsx`:
  - `export class PreviewLinkError extends Error { constructor(message: string, readonly retryable: boolean) }`;
  - `export const previewContentClass` — два набора классов спеки §2.4 п.1 (базовый и `calm:max-sm:`);
  - `export function FilePreview({ open, onOpenChange, name, mime, size, loadLink })`;
  - `export function FilePreviewBody({ name, mime, size, loadLink, initialUrl })`;
  - `loadLink: (mode: 'inline' | 'attachment') => Promise<{ url: string }>`, `size?: number | null`. Своей кнопки «Закрыть» нет, у шапки `pr-14 sm:pr-16`.
- `previewKind(mime: string, name: string): 'pdf' | 'image' | 'video' | 'audio' | 'text' | 'docx' | 'sheet' | 'none'` — сначала расширение, потом mime (таблица спеки §2.4 п.2), `svg` — всегда `none`.
- `preview/decodeText.ts`: `decodeText(bytes: Uint8Array, truncated: boolean): { text: string; encoding: 'utf-8' | 'windows-1251' }`.
- `preview/sheetData.ts`: `readSheets(buf: ArrayBuffer): Promise<{ sheets: { name: string; rows: string[][] }[]; truncatedRows: boolean; truncatedCols: boolean; moreSheets: boolean }>` — единственный `import('xlsx')`. Признаки обрезки — по книге: `true`, если обрезан хоть один лист.
- `preview/DocxView.tsx` — единственный `import('docx-preview')`; `renderAsync(buf, container, container, { className: 'docx-preview', inWrapper: true, renderAltChunks: false, useBase64URL: false })` в отсоединённый `div`, затем шаги 1–5 спеки §2.4 п.3 (`settleImages` → `sanitizeRendered` → `collectBlobUrls` → теневой корень → `watchRendered`).
- `preview/sanitizeRendered.ts`: `sanitizeRendered(root: ParentNode): void`, `settleImages(root: ParentNode, opts: { timeoutMs: number; signal?: AbortSignal }): Promise<void>`, `collectBlobUrls(root: ParentNode): string[]`, `watchRendered(root: ShadowRoot, onBlobUrl: (url: string) => void): () => void` (возвращает `disconnect`).
- Пределы: `pdf` 50 МиБ, `docx` 20 МиБ, `sheet` 5 МиБ; текст — первый 1 МиБ через `Range: bytes=0-1048575`; неизвестный `size` — спека §2.4 п.3а.

- [ ] **Step 1: Пробный замер бандла** (спека §2.4 п.7, до остального кода).
  - `cd frontend && npm view docx-preview version`, затем `npm install docx-preview@<версия> --save-exact --legacy-peer-deps` и `npm install https://cdn.sheetjs.com/xlsx-0.20.3/xlsx-0.20.3.tgz --legacy-peer-deps`. В `package.json` — точная версия без `^` у `docx-preview` и адрес архива у `xlsx`. `git diff --stat package-lock.json` — только эти пакеты и их зависимости.
  - Каркас `preview/sheetData.ts` (`await import('xlsx')` + `read`) и `preview/DocxView.tsx` (`await import('docx-preview')` + `renderAsync`). Временный каркас `FilePreview.tsx` ссылается на оба модуля, то есть импортирует их и использует в своём JSX или функции.
  - **Временное подключение к входу.** Сборщик кладёт в `dist` только модули, достижимые от входа. `vite.config.ts` других входов (`rollupOptions.input`) не задаёт, `import.meta.glob` есть лишь в `features/bpp/modules.ts` и `features/tender/modules.ts`. В R2.4 `FilePreview.tsx` не импортирует никто, и без подключения чанков `xlsx` и `docx-preview` в сборке не будет. Замер дал бы пустые числа, AC-21 прошёл бы вхолостую, а сборка упала бы позже, на коммите R2.5. Поэтому на время замера в `frontend/src/pages/DepartmentFiles.tsx` (лениво грузимая страница `/files`) после импортов добавляется одна строка с меткой `// R2.4-TEMP`:
    ```tsx
    export const R24TempPreview = React.lazy(() => import('@/components/files/FilePreview')); // R2.4-TEMP
    ```
    `React` в файле уже импортирован (`DepartmentFiles.tsx:1`), строку импорта трогать не надо. JSX не трогается. Вызов `React.lazy(...)` сборщик не выбрасывает (у него нет пометки `/*#__PURE__*/`), а `export` держит его наверняка, поэтому `import()` остаётся в коде и чанки создаются.
  - `npm run build`. В отчёт контроллеру: имена и размеры двух новых чанков, `totalJS`, `totalAssets`, сумма первой загрузки (как в R2.0).
  - **Проверка годности замера.** `chunkFileNames` в `vite.config.ts` не задан, а `manualChunks` (`:623-688`) `xlsx`, `docx-preview` и `jszip` не называет. Поэтому чанки получают имя по модулю: `ls dist/assets | grep -E '^(xlsx|docx-preview)-.*\.js$'` находит оба файла, и оба есть в строке `JS Chunks` отчёта. Если имена другие, годятся файлы `dist/assets/*.js`, которых нет в списке R2.0. Их суммарный размер должен быть не меньше 300 КБ. Чанков нет — замер недействителен: стоп и вопрос контроллеру, а не запись пустых чисел.
  - `totalJS` выше потолка нынешнего `check-bundle-size.mjs` (`7.25 * 1024 * 1024`, 7424 КБ) на пробном замере ожидаем: база 7151 КБ + 600–700 КБ. `npm run build` при этом падает на бюджете уже после записи отчёта — числа из отчёта годны. Подъём потолка — только в Step 10.
  - Выше жёстких потолков (`totalJS` > 8448 КБ, `totalAssets` > 11 776 КБ) или чанк > 1 МБ — сначала импорт по именам (`const { read, utils } = await import('xlsx')`) и повторный замер. Не помогло — **стоп**, вопрос владельцу через контроллера с запасным путём спеки (`sheet` и `docx` → `none`).
  - Временная строка остаётся в `DepartmentFiles.tsx` до Step 10: она нужна и итоговому замеру.
- [ ] **Step 1а (контроллер, точка К-1):** проверить, что в отчёте есть оба новых чанка с размерами (проверка годности Step 1), и записать числа пробного замера в строку R2.4 `Plans.md`. Только после этого исполнитель продолжает со Step 2.
- [ ] **Step 2: `previewKind.test.ts`** — `it.each` по всем парам AC-1 спеки (`('application/octet-stream', 'отчёт.DOCX') → 'docx'`, …, `('video/mp4', 'clip') → 'video'`) плюс `('application/pdf; charset=binary', 'x') → 'pdf'`.
- [ ] **Step 3: `decodeText.test.ts`** (AC-29, кроме части `FilePreview`): `it('UTF-8')`, `it('windows-1251')` (`[0xCF, 0xF0, 0xE8, 0xE2, 0xE5, 0xF2]` → «Привет»), `it('BOM снимается')`, `it('обрезанный кусок без хвоста')` (`truncated: true` → «Приве», `utf-8`, без `�`), `it('целый файл с битым хвостом — windows-1251')`. Если `new TextDecoder('windows-1251')` в среде тестов бросает `RangeError` — стоп и вопрос (спека §2.4 п.3), не подмена.
- [ ] **Step 4: `sheetData.test.ts`** (AC-11) на настоящем `xlsx`: книги из `XLSX.utils.aoa_to_sheet` + `XLSX.write(…, { type: 'array' })` — (а) 2001×3 → 2000 строк, `truncatedRows: true`, `truncatedCols: false`; (б) 2000×3 → `truncatedRows: false`; (в) 5×101 → 100 колонок, `truncatedCols: true`; (г) 7 листов 2×2 → 5 листов, `moreSheets: true`; (д) 3×3 — без признаков.
- [ ] **Step 5: `sanitizeRendered.test.ts`:** `it('удаляет опасные элементы и атрибуты')`, `it('ссылки: схемы и target')`, `it('картинки: только blob: и data:image/')`, `it('CSS: @import, url(), image-set')` — все проверки AC-9; `it('collectBlobUrls без дублей')` — `blob:a`, `blob:b`, `blob:c`, без `https://x` и `data:image/png;…` (AC-26); `it('settleImages без img разрешается сразу')` (AC-30, последний пункт); `it('watchRendered чистит поздние узлы и не зацикливается')` — дописанный `img[src="https://evil/late.png"]` удалён, `onclick` снят после микрозадачи, `blob:late2` передан в `onBlobUrl`, вызовов обратного вызова ≤ 3 (AC-30, AC-31).
- [ ] **Step 6: `FilePreview.test.tsx`.** Моки: `fetch` — `vi.fn()`/`vi.stubGlobal`; `URL.createObjectURL` / `URL.revokeObjectURL` — `vi.fn()`; `vi.mock('docx-preview')` (`renderAsync` — шпион); `vi.mock('@/lib/apiError')` (`reportApiError`); `vi.mock('@/api/fileManager', …)` (`downloadFileUrl`); тосты — `@/hooks/use-toast` (как на странице `DepartmentFiles.tsx:27`). `afterEach` — `vi.useRealTimers()`, возврат `navigator.pdfViewerEnabled`. Тесты по AC:
  - PDF: `it('PDF — одна выдача inline, fetch и iframe с blob:')` (AC-2); `it('PDF больше 50 МиБ — без fetch')`, `it('закрытие — revokeObjectURL, во время fetch — abort')` (AC-23); `it('ошибка fetch PDF — «Повторить» выдаёт заново')` (AC-24); `it('pdfViewerEnabled=false — карточка «Открыть / Скачать»')` с `href`, `target="_blank"`, `rel="noopener noreferrer"`, а для `true` и `undefined` — путь AC-2 (AC-28);
  - `it('картинка — зум 25…400 %')` (AC-3);
  - `it('видео — повтор ссылки на первый error, карточка на второй')` (AC-4);
  - текст: `it('текст до 1 МиБ без Range, script — текстом')` (AC-5); `it('текст больше 1 МиБ — Range и пометка')` (AC-6); `it('CSV в windows-1251 — русские буквы и подпись кодировки')` (AC-29);
  - `it('закрытие во время fetch — abort без предупреждений React')` — шпион `console.error` не вызван (AC-7);
  - DOCX: `it('DOCX — отсоединённый узел, опции, теневой корень, внешняя картинка вычищена')` — `renderAsync.mock.calls[0][1].isConnected === false` в момент вызова, четвёртый аргумент `toMatchObject({ renderAltChunks: false, useBase64URL: false })`, `host.shadowRoot.contains(container)`, `<style>` мока не виден в `document.querySelectorAll('style')`, `img[src="https://evil/x.png"]` в корне нет (AC-8); `it('DOCX — blob: освобождаются при закрытии')` (AC-26); `it('DOCX — поздние картинки и наблюдатель')` — `blob:late` через `setTimeout(…, 50)` на фейковых таймерах, `src` не ставится → через 3000 мс `img` нет, дописанные после вставки `https://evil/late.png` и `onclick` сняты, `blob:late2` освобождён (AC-30); `it('DOCX — disconnect раньше revokeObjectURL')` по `mock.invocationCallOrder` (AC-31);
  - `it('пределы DOCX и таблицы — без fetch и import, ровно на пределе — fetch')` (AC-10); `it('неизвестный size: Content-Length, длина тела, 416, 206, пустой файл')` (AC-27);
  - `it('ячейка таблицы с HTML — текстом')` — `img` в таблице нет (AC-12);
  - `it('zip — «Предпросмотр недоступен», Скачать')` (AC-13); `it('Скачать в шапке — attachment и downloadFileUrl')` (AC-14);
  - `it('повторное открытие — новая выдача')` (AC-15); `it('ошибка loadLink — reportApiError и «Повторить»')` (AC-16); `it('PreviewLinkError — текст без reportApiError, retryable решает «Повторить»')` (AC-25);
  - `it('FilePreviewBody с initialUrl — без loadLink при монтировании')` — картинка и PDF (AC-17);
  - `it('Esc, доступные имена, одна кнопка закрытия')` — `getAllByRole('button', { name: /close|закрыть/i })` длины 1, клик → `onOpenChange(false)`; у `FilePreviewBody` такой кнопки нет (AC-19);
  - `it('во весь экран в спокойном виде')` — `className` `DialogContent` содержит пять нужных классов и не содержит пяти запрещённых (AC-22);
  - `describe('ленивость по исходникам')` — `fs.readFileSync` по `FilePreview.tsx`, `previewKind.ts`, `preview/*`: нет `from 'xlsx'` и `from 'docx-preview'`; `import('xlsx')` — только в `sheetData.ts`, `import('docx-preview')` — только в `DocxView.tsx` (AC-18).
- [ ] **Step 7: FAIL.** `cd frontend && npx vitest run src/components/files/__tests__/FilePreview.test.tsx src/components/files/__tests__/previewKind.test.ts src/components/files/__tests__/sanitizeRendered.test.ts src/components/files/__tests__/sheetData.test.ts src/components/files/__tests__/decodeText.test.ts`.
- [ ] **Step 8: Реализация** по Interfaces; ключи `files.preview.*` — в ru и en.
- [ ] **Step 9: PASS.** Команда Step 7 плюс run-only: `src/components/__tests__/RadixLayerStack.test.tsx src/lib/i18n/__tests__/translationKeys.test.ts src/components/hr/__tests__/CardT2SectionDialog.test.tsx src/components/hr/__tests__/EmployeeFormDialog.test.tsx` — зелёные (AC-20).
- [ ] **Step 10: Сборка и бюджет** (AC-21), с временной строкой `// R2.4-TEMP` в `DepartmentFiles.tsx` (Step 1):
  - `npm run build` проходит со всеми тремя потолками; оба новых чанка есть в `dist/assets/` (проверка годности Step 1), каждый ≤ 1 МБ;
  - первая загрузка (вход + `modulepreload` в `dist/index.html`) — не больше +20 КБ к числу R2.0; имён двух новых чанков в `dist/index.html` нет. Проверка не холостая: чанки существуют, но в `index.html` не попали;
  - если нужен подъём — правка `check-bundle-size.mjs` до «итог + ~4 %» (округление вверх до 0,05 МБ, не выше жёстких потолков), со строкой истории: дата, причина, размеры чанков. Итог считается **с** подключением, поэтому в R2.5 сборка не упадёт, если R2.5 не добавит заметного объёма (это проверит К-2);
  - итоговые числа — в отчёт контроллеру.
- [ ] **Step 10а: Откат временного подключения.** Удалить строки с меткой `// R2.4-TEMP` из `DepartmentFiles.tsx`. Затем:
  - `git diff --quiet -- frontend/src/pages/DepartmentFiles.tsx && echo clean` печатает `clean`;
  - `grep -c "R2.4-TEMP" frontend/src/pages/DepartmentFiles.tsx` даёт `0`.

  Файл в коммит R2.4 не входит. Сборку после отката не повторять: без подключения чанков нет, и её числа ничего не говорят. Следующая сборка — К-2.
- [ ] **Step 11: tsc и eslint по файлам.** `npx tsc --noEmit -p tsconfig.app.json 2>&1 | grep -E 'components/files/(FilePreview|previewKind|preview/)'` — ошибок нет (файлы новые); `npx eslint -c eslint.ci.config.js src/components/files/FilePreview.tsx src/components/files/previewKind.ts src/components/files/preview src/components/files/__tests__/FilePreview.test.tsx src/components/files/__tests__/previewKind.test.ts src/components/files/__tests__/sanitizeRendered.test.ts src/components/files/__tests__/sheetData.test.ts src/components/files/__tests__/decodeText.test.ts` — 0 ошибок, без новых `react-hooks/*`. `git diff --name-only` не содержит `components/ui/` и `pages/DepartmentFiles.tsx`.
- [ ] **Step 12: Commit** (контроллер). До коммита проверить: числа пробного замера уже в строке R2.4; `git diff --quiet -- frontend/src/pages/DepartmentFiles.tsx` проходит.
  ```
  feat(files): общий предпросмотр FilePreview — PDF, картинки, видео, текст, DOCX, таблицы

  docx-preview и SheetJS 0.20.3 (cdn.sheetjs.com) — только ленивыми чанками;
  DOCX — в отсоединённый узел, чистка и теневой корень; PDF из blob:;
  текст — строгий UTF-8, иначе windows-1251. Бюджет: <числа>.

  Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
  ```

---

### Task R2.5: «Файлы отдела» — просмотр, скачивание, «Свойства» (п.7а, 7в) `[tdd:required]`

**Lane:** B. **Depends:** R2.4 (общие словари, `FilePreview`, ключ `files.preview.view`), коммит R2.2 (контракт ручек §2.2). Спека §2.5, плюс API-слой §2.6 п.1 (отступление 2).

**Files:**
- Modify: `frontend/src/api/fileManager.ts`:
  - функции §2.5 п.1: `fetchDepartmentFileLink(fileId, mode = 'inline')`, `fetchDepartmentFile(fileId)`, `updateDepartmentFile(fileId, { description })`;
  - **и** шесть функций §2.6 п.1: `listFileShares`, `shareFileWithUsers`, `createFileShareLink`, `revokeFileShare`, `fetchSharedWithMe`, `searchShareRecipients`;
  - `downloadFileUrl` не меняется.
- Modify: `frontend/src/types/fileManager.ts`:
  - `DepartmentFile` + `mime_type: string`, `updated_at: string`. Тип — `string`, без `| null`: на бэкенде `DepartmentFile.mime_type` — `CharField` NOT NULL с умолчанием `application/octet-stream` (`apps/hr/models.py:2178-2180`), а проп `FilePreview.mime` — `string`. С `| null` передача `mime={file.mime_type}` дала бы новую ошибку tsc в `DepartmentFiles.tsx`. Моки тестов несут строку (`'application/pdf'`);
  - `DepartmentFileDetail` (поля §2.2 AC-6 + обязательные `can_share: boolean`, `shares: FileShare[]`);
  - `FileLink` — импортом из `types/files.ts` (`export interface FileLink`, `:108`), без копии;
  - `FileShare`, `ShareUsersResult`, `FileShareLinkCreated` (строка доступа + `token` + `path`, без `url`), `SharedWithMeItem`, `ShareRecipient`, `SharedFileOpenResponse` (ответ §2.3 п.12).
- Modify: `frontend/src/pages/DepartmentFiles.tsx` — карточка файла (`:595-660`). Имя — кнопка предпросмотра. Действия: «Просмотр» (`t('files.preview.view', 'Просмотр')`), «Скачать», «Свойства», «Удалить». Контейнер действий (`:632`) + `focus-within:opacity-100 [@media(hover:none)]:opacity-100`. `file.file_url` не читается.
- Create: `frontend/src/pages/departmentFiles/FilePropertiesDialog.tsx` — окно спеки §2.5 п.3, без блока «Ссылки и доступы».
- Modify: словари ru/en — `files.actions.*`, `files.properties.*`.
- Tests: `frontend/src/api/__tests__/fileManager.test.ts` (новый), `frontend/src/pages/departmentFiles/__tests__/FilePropertiesDialog.test.tsx` (новый), `frontend/src/pages/__tests__/DepartmentFiles.test.tsx` (дописать).
- Run-only: `src/api/__tests__/search.test.ts`, `src/lib/i18n/__tests__/translationKeys.test.ts`, тесты Т-2.

**Interfaces:**
- Пути — через `api/client.ts` (как соседние функции файла):

  | Функция | Метод и путь (`/api/hr/v1/`) | Тело / параметры |
  |---|---|---|
  | `fetchDepartmentFileLink` | `GET department-files/<id>/link` | `params: { mode }` |
  | `fetchDepartmentFile` | `GET department-files/<id>` | — |
  | `updateDepartmentFile` | `PATCH department-files/<id>` | `{ description }` |
  | `listFileShares` | `GET department-files/<id>/shares` | — |
  | `shareFileWithUsers` | `POST department-files/<id>/shares` | `{ kind: 'user', user_ids, expires_in_days }` |
  | `createFileShareLink` | `POST department-files/<id>/shares` | `{ kind: 'link', audience, expires_in_days, confirm_external }` |
  | `revokeFileShare` | `DELETE department-file-shares/<shareId>` | — |
  | `fetchSharedWithMe` | `GET department-files/shared-with-me` | — |
  | `searchShareRecipients` | `GET department-files/share-recipients` | `params: { q }` |

- `FilePropertiesDialog({ fileId, open, onOpenChange })` — `useQuery(['department-file', fileId], …)`. Правка при `can_edit`: поле до 2000 символов, «Сохранить» → `updateDepartmentFile`, затем `invalidateQueries` по `['department-files']` и `['department-file', fileId]`, тост. Ошибка — тост с текстом сервера (`explainedDetail` / `reportApiError` — как на странице), введённый текст сохраняется. Полей `can_share` / `shares` окно в этой задаче не читает.

- [ ] **Step 1: `fileManager.test.ts` (новый).** `const api = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() }))`, `vi.mock('@/api/client', () => ({ default: api }))`:
  - `it('fetchDepartmentFileLink(5, "attachment") — GET …/department-files/5/link с mode')`; `it('fetchDepartmentFile и updateDepartmentFile — метод, путь, тело')` (AC-1);
  - `it.each` по шести функциям доступа — метод, путь (оканчивается нужным сегментом), тело или `params` из таблицы Interfaces (отступление 2; критерий плана, проверяет контракт §2.3).
- [ ] **Step 2: `FilePropertiesDialog.test.tsx` (новый).** `@/api/fileManager` замокан. Ответ карточки — с `can_share: false, shares: []`:
  - `it('показывает имя, тип, расширение, размер, отдел, «Корень отдела», загрузившего и две даты')` (AC-6);
  - `it('правка описания сохраняет и инвалидирует список')` — `updateDepartmentFile(id, { description })`, новое описание в окне, `invalidateQueries` с `['department-files']` (AC-7);
  - `it('2001 символ — «Сохранить» выключена')` (AC-8); `it('can_edit=false — поля правки нет')` (AC-9);
  - `it('ошибка сохранения — тост, текст не потерян')` (AC-10).
- [ ] **Step 3: `DepartmentFiles.test.tsx` (дописать).** `FilePreview` — настоящий; `fetch` и `URL.createObjectURL` — моки; в мок `@/api/fileManager` (`:17-26`) добавить `fetchDepartmentFileLink`, `fetchDepartmentFile`, `updateDepartmentFile`, `downloadFileUrl`:
  - `it('клик по имени PDF — один fetchDepartmentFileLink inline, iframe с blob:')` (AC-2);
  - `it('«Скачать» — attachment и downloadFileUrl с выданным url')` — ни одного вызова с `file_url`; по исходнику: `readFileSync('src/pages/DepartmentFiles.tsx')` не содержит `file_url` (AC-3);
  - `it('ошибка ссылки 403 — тост, без скачивания')` (AC-4);
  - `it('действия видны без наведения и названы')` — у контейнера классы `focus-within:opacity-100` и `[@media(hover:none)]:opacity-100`, кнопки «Просмотр», «Скачать», «Свойства», «Удалить» по `getByRole('button', { name })` (AC-5);
  - прежние тесты файла (папки, `bg-page` трёх корней) — без правок (AC-11).
- [ ] **Step 4: FAIL.** `cd frontend && npx vitest run src/api/__tests__/fileManager.test.ts src/pages/departmentFiles/__tests__/FilePropertiesDialog.test.tsx src/pages/__tests__/DepartmentFiles.test.tsx`.
- [ ] **Step 5: Реализация** по Files и Interfaces; ключи — в ru и en.
- [ ] **Step 6: PASS.** Команда Step 4 плюс run-only `src/api/__tests__/search.test.ts src/lib/i18n/__tests__/translationKeys.test.ts src/components/hr/__tests__/CardT2SectionDialog.test.tsx src/components/hr/__tests__/EmployeeFormDialog.test.tsx` — зелёные.
- [ ] **Step 7: tsc и eslint по файлам.** `grep -E 'pages/DepartmentFiles|departmentFiles/FilePropertiesDialog|api/fileManager|types/fileManager'` — не больше базы R2.0. `api/search.ts` импортирует `searchFiles` из `api/fileManager.ts` (`:18`), его тоже смотреть: `grep -E 'api/search'`. eslint по четырём исходникам и трём тестам — 0 ошибок.
- [ ] **Step 8: Commit** (контроллер, файлы задачи + `Plans.md`; R2.5 — `cc:WIP`, отступление 3):
  ```
  feat(files): «Файлы отдела» — просмотр, скачивание по ссылке и «Свойства»

  Ссылка на байты — только department-files/<id>/link (5 минут); действия
  видны без наведения; правка описания. API-слой и типы доступов — под R2.6.

  Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
  ```
- [ ] **Step 9 (контроллер, точка К-2 — после коммита R2.5, до старта R2.6):**
  - `cd frontend && npm run build` — три потолка `check-bundle-size.mjs` соблюдены уже с настоящим подключением `FilePreview` из `DepartmentFiles.tsx`. Чанки `xlsx-*` и `docx-preview-*` есть в `dist/assets/`, но не в `dist/index.html`; первая загрузка — в пределах AC-21 §2.4 (+20 КБ к R2.0);
  - `npx tsc --noEmit -p tsconfig.app.json > <scratchpad>/tsc-after-r25.txt 2>&1`. Снимок — база R2.6 (G-10), путь к нему контроллер передаёт исполнителю B вместе с командой старта R2.6;
  - сборка упала — по правилам «К-2 упала на бюджете» (G-«Точки контроллера»): исправление `fix(files)` полосы B до старта R2.6.
- [ ] **Step 10 (контроллер, точка К-3 — после коммитов R2.1…R2.7, до R2.8): AC-12 в браузере.** Проверку не делать раньше К-3: стенд исполняет рабочее дерево обеих полос (отступление 3).
  - Предусловие: `git status --porcelain` — только `Plans.md`.
  - Стенд: `docker compose -f docker-compose.test-local.yml up -d --build`, затем `docker compose -f docker-compose.test-local.yml exec backend-web python manage.py migrate_companies` (схемы компаний с `hr/0049`), затем `./scripts/bpp-e2e-seed.sh`.
  - Два сотрудника одного отдела на `http://group.localhost:3000/files`. Первый загружает PDF, PNG, MP4, DOCX, XLSX и CSV в `windows-1251`.
  - Второй открывает каждый файл в предпросмотре; «Скачать» сохраняет файл с исходным именем (кириллица).
  - Окно 390×844: действия карточки видны без наведения.
  - Прошла — `cc:完了 [<коммит>]`; нет — возврат полосе B (G-«Точки контроллера», «К-3 не прошла»).

---

### Task R2.6: «Поделиться», «Мне поделились», страница ссылки (п.7б) `[tdd:required]`

**Lane:** B. **Depends:** коммит R2.5 (общие `DepartmentFiles.tsx`, `FilePropertiesDialog.tsx`, словари; API-слой) и точка К-2 после него (сборка, снимок tsc — база этой задачи), коммит R2.3а (контракт ручек). Спека §2.6 (кроме API-слоя п.1, он в R2.5 — отступление 2).

**Files:**
- Modify: `frontend/src/pages/DepartmentFiles.tsx` — вкладки `?tab=files|shared` (`replace`, прочие параметры сохраняются), «Поделиться» на каждой карточке «Файлов отдела», вкладка `SharedWithMe`.
- Create: `frontend/src/pages/departmentFiles/ShareFileDialog.tsx` (вместе с экспортом `shareLinkUrl(path)`), `frontend/src/pages/departmentFiles/SharedWithMe.tsx`.
- Modify: `frontend/src/pages/departmentFiles/FilePropertiesDialog.tsx` — блок «Ссылки и доступы» (`detail.shares`, только чтение) и «Поделиться» при `detail.can_share`; у получателя блока нет.
- Create: `frontend/src/pages/public/sharedFileApi.ts`, `frontend/src/pages/public/SharedFile.tsx`.
- Modify: `frontend/src/app/routing/lazyPages.ts` (`SharedFile`), `frontend/src/app/routing/routeDefinitions.ts` (`{ path: '/s/f/:token', component: lazyPages.SharedFile }` в `publicRoutes`).
- Create: `frontend/src/app/routing/bareRoutes.ts`, `frontend/src/app/components/AppShellGate.tsx`.
- Modify: `frontend/src/App.tsx` (`:160-193`) — в `<AppShellGate>` обёрнуты `NotificationsChrome` и блок `hasAccessToken && …` (`BottomNav`, `ConferenceNotifier`, `MailboxPasswordPrompt`). Снаружи остаются `DeferredToaster`, `DeferredSonner`, `ServiceUnavailableListener`, `UiStyleScope`, `ScrollToTop`, `BodyPointerEventsGuard`, `AppRoutes`.
- Modify: `frontend/src/lib/telemetry.ts` — `maskSecretUrl` (`:42-44`) на четыре префикса; `message` и `stack` у `reportClientError` — через неё.
- Modify: словари ru/en — `files.share.*`, `files.sharedWithMe.*`, `files.sharedPage.*`, `files.tabs.*`.
- Tests — новые: `pages/departmentFiles/__tests__/ShareFileDialog.test.tsx`, `pages/departmentFiles/__tests__/SharedWithMe.test.tsx`, `pages/public/SharedFile.test.tsx`, `pages/public/sharedFileApi.test.ts`, `app/components/__tests__/AppShellGate.test.tsx`. Дописать: `lib/telemetry.test.ts`, `pages/__tests__/DepartmentFiles.test.tsx`, `pages/departmentFiles/__tests__/FilePropertiesDialog.test.tsx` (все — в `frontend/src/`).
- Run-only: `src/api/__tests__/fileManager.test.ts`, `src/lib/ux/uiStyle.test.ts`, `src/components/RequireAuth.test.tsx`, `src/components/__tests__/notificationToast.integration.test.tsx`, `src/components/__tests__/ConferenceNotifier.test.tsx`, `src/pages/public/SupplierTender.test.tsx`, `src/app/routing/routeDefinitions.test.ts`, сторож словаря и Т-2.
- Не трогать: `api/fileManager.ts`, `types/fileManager.ts` (R2.5), `api/client.ts` (из него — только импорт `refreshAccessToken`), `lib/ux/uiStyle.ts`, `/supplier/`.

**Interfaces:**
- `sharedFileApi.ts`:
  - `const base = (import.meta.env.VITE_API_BASE_URL ?? '/api').toString().replace(/\/+$/, '')`; литерала `/api/hr/v1/` и `console.` нет;
  - `fetchSharedFileByToken(token, mode, accessToken)` и `fetchPublicSharedFile(token, mode)` → `Promise<{ status: number; data?: SharedFileOpenResponse; retryAfter?: number }>`. Обе не бросают на 4xx. Токен — через `encodeURIComponent`. Опции `credentials: 'omit'`, `cache: 'no-store'`, `referrerPolicy: 'no-referrer'`. Тело не JSON (`Content-Type` не `application/json`) не разбирается;
  - `openSharedLink(token, mode)` — порядок спеки §2.6 п.6: запомненный путь на время жизни модуля страницы; `getAccessToken()` на каждый вызов; 401 → одно `refreshAccessToken()` → повтор JWT → анонимный; 403 → анонимный; 404 JWT — без анонимного повтора; не больше трёх запросов на вызов;
  - `sharedLoadLink(token): (mode) => Promise<{ url: string }>`: 200 → `data.link`; иначе `throw new PreviewLinkError(текст, retryable)` по правилам спеки §2.6 п.6.
- `SharedFile.tsx` — `FilePreviewBody` с `initialUrl = link.url` и `loadLink = sharedLoadLink(token)`; корень `bg-page`; 404 без входа — ещё `<Link to="/login" state={{ from: location }}>`.
- `bareRoutes.ts`: `BARE_PREFIXES = ['/s/f/'] as const`, `isBareAppPath(pathname)` (префикс или ровно `/s/f`). `AppShellGate({ children })` — `isBareAppPath(useLocation().pathname) ? null : children`.
- `ShareFileDialog({ fileId, fileName, open, onOpenChange })`. Вкладки «Сотрудникам» / «По ссылке», «Действующие доступы» — по спеке §2.6 п.2. Срок — `[1, 3, 7, 14, 30, 60, 90]`, по умолчанию 7. Адрес ссылки — `shareLinkUrl(path) = new URL(path, window.location.origin).toString()`, только в состоянии окна.
- `SharedWithMe` — ключ `['department-files', 'shared-with-me']`. `?file=<id>` один раз открывает предпросмотр. Если файла нет — тост «Доступ к файлу закончился или отозван» и снятие `file`. 403/404 ссылки — тот же тост и перечитывание.

- [ ] **Step 1: `sharedFileApi.test.ts` (новый)** — `fetch`, `getAccessToken` (`@/lib/auth/profileStorage`), `refreshAccessToken` (`@/api/client`, `importOriginal` не нужен — только эта функция) замоканы; шпионы `clearAuthStorage` и `window.location`:
  - `it('401 и неудачный refresh — один анонимный запрос, хранилище цело')`; `it('401 и удачный refresh — повтор JWT с новым токеном')`; `it('403 — анонимный без refresh')` (AC-15);
  - `it('опции fetch, база из VITE_API_BASE_URL')` (AC-21). `base` вычисляется на уровне модуля `sharedFileApi.ts` (Interfaces). Поэтому `vi.stubEnv` после статического импорта модуля ничего не меняет, и в этом тесте модуль грузится заново после подмены:
    ```ts
    afterEach(() => { vi.unstubAllEnvs(); vi.resetModules(); });
    it('…', async () => {
      vi.stubEnv('VITE_API_BASE_URL', 'https://api.example/base/');
      vi.resetModules();
      const mod = await import('./sharedFileApi'); // тест лежит рядом: pages/public/sharedFileApi.test.ts
      await mod.fetchPublicSharedFile('t', 'inline');
      expect(fetchMock.mock.calls[0][0]).toMatch(/^https:\/\/api\.example\/base\/hr\/v1\//);
    });
    ```
    - Ветка «без переменной» — `vi.stubEnv('VITE_API_BASE_URL', undefined)`, затем `vi.resetModules()` и `await import(...)`; ожидается адрес, начинающийся с `/api/hr/v1/`. Vitest 3.2.4 принимает `undefined` у `stubEnv` и удаляет переменную. Без явного удаления подхватился бы `.env` разработчика (в `.env.example` — `VITE_API_BASE_URL="/api/"`).
    - `vi.mock(...)` модулей `@/lib/auth/profileStorage` и `@/api/client` переживают `resetModules`: фабрики перезапускаются при новом импорте. Шпионы, нужные тесту, берутся через `vi.hoisted`.
    - Остальные тесты файла импортируют модуль так же, динамически после `resetModules`, или живут в отдельном `describe` со статическим импортом и без `stubEnv`.
    - По исходнику: импорты из `@/api/client` — только `refreshAccessToken`, нет `console.` и `/api/hr/v1/`; у `fetch` — `credentials: 'omit'`, `cache: 'no-store'`, `referrerPolicy: 'no-referrer'`;
  - `it('sharedLoadLink: 404, 429 с Retry-After, 429 text/html — PreviewLinkError')`; `it('404 JWT при показе — без анонимного повтора')` (AC-28);
  - `it('запомненный JWT-путь: новый токен, 401→refresh, 401→аноним, повтор снова 401, токен пропал')` — до трёх запросов на вызов, `clearAuthStorage` не вызван (AC-29).
- [ ] **Step 2: `SharedFile.test.tsx` (новый)**, рядом с `SupplierTender.test.tsx`. `@/api/client` замокан целиком (`default` с `get`/`post`/`request` — шпионы, `refreshAccessToken` — шпион), `FilePreviewBody` — настоящий, `fetch` — мок:
  - `it('с токеном — один JWT-запрос, имя, «Поделился …», дата')` (AC-13); `it('без токена — только анонимный, название компании')` (AC-14);
  - `it('старая сессия — файл показан, без /login')` (AC-15);
  - `it('initialUrl — один запрос при монтировании, «Скачать» — второй тем же путём')` (AC-16);
  - `it('404 без входа — «Войти», со входом — без, «Компания не найдена» — тот же текст')` (AC-17);
  - `it('429: Retry-After 42 и text/html')` (AC-18);
  - `it('маршрут /s/f/:token публичный, вид спокойный')` — `publicRoutes` содержит путь без `requiresAuth`, `protectedRoutes` — нет, `uiStyleFor('/s/f/x') === 'calm'` (AC-19);
  - `it('общий клиент не вызван')` — `api.get` / `post` / `request` не вызваны на сценариях AC-13…AC-18, `refreshAccessToken` — только в ветке 401 (AC-24);
  - `it('повторная выдача: 404 и 429 на «Скачать», 404 на повторе плеера')` (AC-28); `it('запомненный путь на странице')` (AC-29).
- [ ] **Step 3: `AppShellGate.test.tsx` (новый):** `it.each(['/s/f/abc', '/s/f'])('без детей на %s')`, `it.each(['/files', '/s/files', '/supplier/abc', '/'])('с детьми на %s')`, `isBareAppPath('/s/fx') === false` (AC-22); `it('App.tsx: оболочка внутри ворот, тосты и маршруты — снаружи')` — по исходнику `App.tsx`: каждый из `NotificationsChrome`, `BottomNav`, `ConferenceNotifier`, `MailboxPasswordPrompt` стоит между `<AppShellGate>` и `</AppShellGate>`, а `DeferredToaster`, `DeferredSonner`, `AppRoutes` — вне этого отрезка (AC-23).
- [ ] **Step 4: `telemetry.test.ts` (дописать):** `it.each` по путям AC-25 (маскируются четыре префикса, `?x=1#a` сохраняется, прежние `/supplier/` зелёные, `/files?tab=shared` и `…/12/shares` не тронуты); `it('reportClientError маскирует url, message и stack')` — в теле мока `fetch` нет сырого токена (AC-26).
- [ ] **Step 5: `ShareFileDialog.test.tsx` (новый)** — `@/api/fileManager` замокан, таймеры G-17:
  - `it('поиск от 2 символов с задержкой 300 мс')` (AC-1);
  - `it('выдача двум на 30 дней, по умолчанию 7, 403 — тост, выбор цел')` (AC-2);
  - `it('«любому» — только с галочкой, confirm_external: true')` (AC-3); `it('«сотрудникам» — confirm_external: false, галочки нет')` (AC-4);
  - `it('адрес из origin и path, копирование')` — ответ `{ path: '/s/f/abc', token: 'abc', … }`, поле — `window.location.origin + '/s/f/abc'`, `navigator.clipboard.writeText` с тем же адресом; `shareLinkUrl('/s/f/abc')` при подменённом `origin` `https://htq.htq.group` → `https://htq.htq.group/s/f/abc` (AC-5);
  - `it('после закрытия адреса нет, в хранилищах — ни токена, ни адреса')` (AC-6);
  - `it('«Отозвать» только при can_revoke, затем перечитывание')` (AC-7).
- [ ] **Step 6: `SharedWithMe.test.tsx` (новый):** `it('?file=12 в списке — один предпросмотр')`, `it('?file= нет в списке — тост и снятие параметра')` (AC-11); `it('пусто — «С вами пока ничем не поделились»')` (AC-12); `it('без «Поделиться»')` (AC-8, часть).
- [ ] **Step 7: `DepartmentFiles.test.tsx` и `FilePropertiesDialog.test.tsx` (дописать):** `it('«Поделиться» на каждой карточке «Файлов отдела»')` (AC-8); `it('?tab=shared открывает «Мне поделились», клик — ?tab=files с прочими параметрами')` (AC-9); `it('сотрудник без отдела — вкладки, общие файлы, «нет папок»')` (AC-10); в `FilePropertiesDialog.test.tsx`: `it('can_share=false — ни кнопки, ни блока; true — оба')` (AC-8).
- [ ] **Step 8: FAIL.** `cd frontend && npx vitest run src/pages/public/sharedFileApi.test.ts src/pages/public/SharedFile.test.tsx src/app/components/__tests__/AppShellGate.test.tsx src/lib/telemetry.test.ts src/pages/departmentFiles/__tests__/ShareFileDialog.test.tsx src/pages/departmentFiles/__tests__/SharedWithMe.test.tsx src/pages/__tests__/DepartmentFiles.test.tsx src/pages/departmentFiles/__tests__/FilePropertiesDialog.test.tsx`.
- [ ] **Step 9: Реализация** по Files и Interfaces; ключи — в ru и en.
- [ ] **Step 10: PASS.** Команда Step 8 плюс run-only: `src/api/__tests__/fileManager.test.ts src/lib/ux/uiStyle.test.ts src/components/RequireAuth.test.tsx src/components/__tests__/notificationToast.integration.test.tsx src/components/__tests__/ConferenceNotifier.test.tsx src/pages/public/SupplierTender.test.tsx src/app/routing/routeDefinitions.test.ts src/lib/i18n/__tests__/translationKeys.test.ts src/components/hr/__tests__/CardT2SectionDialog.test.tsx src/components/hr/__tests__/EmployeeFormDialog.test.tsx` — зелёные без правок (AC-27).
- [ ] **Step 11: tsc и eslint по файлам.** `grep -E 'pages/DepartmentFiles|departmentFiles/|pages/public/(SharedFile|sharedFileApi)|routing/(routeDefinitions|lazyPages|bareRoutes)|AppShellGate|src/App\.tsx|lib/telemetry'` — не больше, чем в снимке точки К-2 (`<scratchpad>/tsc-after-r25.txt`, G-10). Тот же `grep` по снимку даёт базу. eslint по всем исходникам и тест-файлам задачи — 0 ошибок, без новых `react-hooks/*`.
- [ ] **Step 12: Commit** (контроллер; R2.6 — `cc:WIP`, отступление 3):
  ```
  feat(files): «Поделиться», «Мне поделились» и страница ссылки /s/f/

  Окно выдачи доступа и ссылки (адрес — от window.location.origin), отзыв по
  can_revoke; вкладка «Мне поделились» и переход из уведомления; страница
  ссылки — свой fetch с refreshAccessToken, без оболочки приложения
  (AppShellGate); токен маскируется в телеметрии.

  Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
  ```
- [ ] **Step 13 (контроллер, точка К-3 — вместе с R2.5 Step 10, после коммитов R2.1…R2.7, до R2.8): AC-20 в браузере.**
  - Предусловие и стенд — как в R2.5 Step 10: `git status --porcelain` только с `Plans.md`, пересборка, `migrate_companies` (`hr/0049`), сид.
  - Проверить: выдача коллеге → колокольчик → `/files?tab=shared&file=…` открывает файл. Скопированный адрес начинается с `http://group.localhost:3000/s/f/`, а не с `http://backend-web:8000`.
  - «Любому» — открывается в приватном окне без входа. «Только сотрудникам» — там же «Ссылка не работает… Войти», после входа открывается.
  - «Любому» в обычном окне с удалённым вручную refresh-токеном открывается без перехода на `/login`. На странице ссылки нет нижнего меню, колокольчика и почтового баннера. Отозванная ссылка — та же ошибка.
  - `docker logs htqweb-local-backend-web-1 2>&1 | grep -c "<токен>"` → 0. Access-лог nginx — только если стенд с шлюзом, иначе «не проверено».
  - Прошла — `cc:完了 [<коммит>]`; нет — возврат полосе B.

---

### Task R2.7: Предпросмотр документов «Личного дела» (п.15) `[tdd:required]`

**Lane:** A (отступление 1). **Depends:** коммит R2.4 (`FilePreview`, ключ `files.preview.view`); в полосе — после R2.3б. Спека §2.7.

**Files:**
- Modify: `frontend/src/components/files/FilesPanel.tsx`:
  - проп `preview?: boolean` (по умолчанию `false`);
  - при `true` — кнопка-значок `Eye` с `aria-label={t('files.preview.view', 'Просмотр')}` рядом с каждым `FileLink`: строка документа (`DocumentItem`, `:303`) и каждая строка версии (`VersionRow`, `:251`);
  - `const FilePreview = lazy(() => import('./FilePreview').then((m) => ({ default: m.FilePreview })))`, диалог — внутри `<Suspense fallback={null}>`, только при `preview` и открытом окне.
- Modify: `frontend/src/features/hr/personnelFile/PersonnelFileTab.tsx:266-272` — `preview` у `FilesPanel`.
- Modify: `frontend/src/features/hr/personnelFile/ChecklistView.tsx` — `DocumentRow` (`:69-155`): та же кнопка-значок, ленивый `FilePreview` тем же приёмом (`import('@/components/files/FilePreview')` внутри `lazy(`).
- Tests: `frontend/src/components/files/__tests__/FilesPanel.test.tsx` (дописать), `frontend/src/features/hr/personnelFile/__tests__/PersonnelFileTab.test.tsx` (мок `FilesPanel` на `:31` — передавать и проверять `preview`), `frontend/src/features/hr/personnelFile/__tests__/ChecklistView.test.tsx` (новый).
- Run-only: `src/features/bpp/core/BppDocumentShell.test.tsx`, `src/features/tender/requests/RequestCardPage.test.tsx`, `src/features/tender/tenders/DeliveryTab.test.tsx`, `src/features/hr/recruitment/__tests__/RecruitmentCardBlocks.test.tsx`, `src/lib/i18n/__tests__/translationKeys.test.ts`, тесты Т-2.
- **Не трогать:** словари (G-7, отступление 1), `FilePreview.tsx` и `preview/*` (R2.4), вызовы `FilesPanel` в БЗО, тендере и рекрутинге, бэкенд.

**Interfaces:**
- Consumes (R2.4): `FilePreview` (`{ open, onOpenChange, name, mime, size?, loadLink }`), ключ `files.preview.view`.
- `FilesPanel`: `loadLink = () => filesApi.link(ownerType, ownerId, version.document_id, version.id)`, `name = version.name`, `mime = version.mime`, `size = version.size`. Кнопка есть при `readOnly` и у удалённого после отправки документа. Клик по имени (`FileLink`) не меняется.
- **`mode` у `loadLink` здесь намеренно не используется** (и в `FilesPanel`, и в `ChecklistView`). `filesApi.link` (`api/files.ts:76-83`) выдаёт одну ссылку подсистемы `apps.files`, без режима `dl=1`. Каждая выдача пишет `file_downloaded` в журнал, а другой ручки у подсистемы нет, и волна её не заводит. «Скачать» в окне всё равно работает: `FilePreview` зовёт `loadLink('attachment')`, затем `downloadFileUrl(url)` (`api/fileManager.ts:96-103`). Тот ставит `a.download = ''` на ссылку того же origin, и браузер сохраняет файл, а не открывает его. Поэтому в R2.7 AC-14 §2.4 («attachment и downloadFileUrl») проверяется только вызовом: `loadLink` получил `'attachment'`, `filesApi.link` вызван ещё раз, `downloadFileUrl` — с выданным `url` (Step 1, AC-4). Заголовка `Content-Disposition: attachment` у этой ссылки не ждут. Сигнатура `(mode) => …` сохраняется ради типа пропа `FilePreview`: параметр объявляется как `_mode` или опускается.
- `ChecklistView` / `DocumentRow`: `loadLink = () => filesApi.link(PERSONNEL_FILE_OWNER, employeeId, doc.document_id, doc.file_id)`, `name = doc.name`, `mime = ''`, `size` не передаётся. Кнопка — при любом `canEdit` и у изъятого (`entry.extracted_at`).

- [ ] **Step 1: `FilesPanel.test.tsx` (дописать).** `fetch` и `URL.createObjectURL` — моки, `filesApi.link` — шпион существующего мока `@/api/files`; окна ждать через `findBy…`:
  - `it('preview: три кнопки «Просмотр» у документа с двумя версиями')` (AC-1);
  - `it('«Просмотр» PDF — один filesApi.link нужной версии, iframe с blob:')` (AC-2);
  - `it('повторное открытие — второй filesApi.link')` (AC-3); `it('«Скачать» в окне — ещё filesApi.link и downloadFileUrl')` (AC-4);
  - `it('readOnly + preview — «Просмотр» есть, загрузки и удаления нет')` (AC-5);
  - `it('без preview — кнопок нет, модуль не грузится')` — `queryAllByRole('button', { name: 'Просмотр' })` пуст (AC-6);
  - `it('ленивый импорт по исходнику')` — в `FilesPanel.tsx` нет `from './FilePreview'` и `from '@/components/files/FilePreview'`, есть `import('./FilePreview')` внутри `lazy(` (AC-8).
  - Прежние 16 тестов файла — без правок (AC-6).
- [ ] **Step 2: `PersonnelFileTab.test.tsx`.** Мок `FilesPanel` (`:31`) получает `preview` и пишет `data-preview={String(preview)}`. `it('вкладка «Файлы» включает предпросмотр')` — `data-preview="true"` (AC-7).
- [ ] **Step 3: `ChecklistView.test.tsx` (новый).** `@/api/files` замокан, `fetch` — мок. Пропсы и данные — по `ChecklistView.tsx` и типу `PersonnelFileDocument` (`api/personnelFile.ts:37-45`):
  - `it('документ пункта открывается в предпросмотре')` — `{ document_id: 'd1', file_id: 7, name: 'Приказ.pdf' }`: клик «Просмотр» → `filesApi.link('hr.employee', <employeeId>, 'd1', 7)` один раз, `iframe` с `blob:` (AC-9);
  - `it('кнопка есть без права правки и у изъятого документа')` (AC-9);
  - `it('повторное открытие — второй filesApi.link')` (AC-9);
  - `it('ленивый импорт по исходнику')` (AC-10).
- [ ] **Step 4: FAIL.** `cd frontend && npx vitest run src/components/files/__tests__/FilesPanel.test.tsx src/features/hr/personnelFile/__tests__/PersonnelFileTab.test.tsx src/features/hr/personnelFile/__tests__/ChecklistView.test.tsx`.
- [ ] **Step 5: Реализация** по Interfaces. Понадобился текст, кроме `files.preview.view`, — стоп и вопрос контроллеру (отступление 1).
- [ ] **Step 6: PASS.** Команда Step 4 плюс run-only `src/features/bpp/core/BppDocumentShell.test.tsx src/features/tender/requests/RequestCardPage.test.tsx src/features/tender/tenders/DeliveryTab.test.tsx src/features/hr/recruitment/__tests__/RecruitmentCardBlocks.test.tsx src/lib/i18n/__tests__/translationKeys.test.ts src/components/hr/__tests__/CardT2SectionDialog.test.tsx src/components/hr/__tests__/EmployeeFormDialog.test.tsx` — зелёные без правок (AC-6).
- [ ] **Step 7: tsc и eslint по файлам.** `grep -E 'files/FilesPanel|personnelFile/(PersonnelFileTab|ChecklistView)'` — не больше базы R2.0. eslint по трём исходникам и трём тестам — 0 ошибок, без новых `react-hooks/*`. `git diff --name-only -- frontend/public/locales` — пусто.
- [ ] **Step 8: Commit:**
  ```
  feat(hr): предпросмотр документов «Личного дела» — вкладка «Файлы» и раздел «Документы»

  FilesPanel получает проп preview (по умолчанию выключен, БЗО и тендер не
  меняются) и грузит FilePreview лениво; каждое открытие — новая выдача
  ссылки и запись file_downloaded.

  Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
  ```

---

### Task R2.8: Документация по итогам волны

**Lane:** A (последней). **Depends:** закоммичены R2.3б и R2.7; точка К-3 пройдена, у R2.5 и R2.6 стоит `cc:完了`; полная проверка контроллера (ниже) пройдена — её удобно делать в одном окне с К-3, на том же чистом дереве. Спека §2.8.

**Перед задачей (контроллер)** — в дереве без незакоммиченных правок:
- `npx tsc --noEmit -p tsconfig.app.json` — не больше базы R2.0;
- `npx vitest run` — падения только из списка R2.0;
- `npx eslint . -c eslint.ci.config.js` — 0 ошибок;
- `npm run build` — три потолка соблюдены, первая загрузка — в пределах AC-21;
- бэкенд — `-m pytest apps/core/tests/test_app_isolation.py apps/access/tests/test_gate.py apps/core/tests/test_invariants.py apps/notifications/tests/test_groups.py apps/notifications/tests/test_links_mirror.py apps/hr/tests/test_department_file_links.py apps/hr/tests/test_department_file_shares.py apps/hr/tests/test_department_file_share_links.py apps/media_files/tests -q`;
- `./scripts/check-monitoring-config.sh` (если не сделан в R2.3б Step 8).

Рост ошибок или новое падение — сверка по файлам и возврат виновной задаче.

**Files:** Modify `API.md` (раздел `apps.hr` `:507-515`, раздел `apps.media_files` `:883-890`), `STRUCTURE.md` (раздел `components/` около `:434-440`, перечень страниц около `:432`, раздел `app/`), `CLAUDE.md` (один абзац о файлах отдела — по тексту спеки §2.8 п.3, рядом с абзацем «Файловая подсистема ТЗ §21»).

- [ ] **Step 1: `API.md`** — строки ручек спеки §2.8 п.1, с правами (таблица §2.3 п.7), сроком 5 минут, одним 404, лимитами (по пользователю у `shared-files`, по IP у `public/files`), 403 `company_required` и `path` вместо `url`; в `apps.media_files` — `?dl=1` в подписи и `interface.signed_url`.
- [ ] **Step 2: `STRUCTURE.md`** — по спеке §2.8 п.2.
- [ ] **Step 3: `CLAUDE.md`** — абзац по спеке §2.8 п.3 (все перечисленные там правила; на бою — `migrate_companies` с `hr/0049`).
- [ ] **Step 4: Проверка** (из корня):
  - `for w in "department-files/{id}/link" "shared-files/{token}" "public/files/{token}" "dl=1"; do grep -cF "$w" API.md; done` — каждое ≥ 1 (AC-1);
  - `for w in FilePreview SharedFile ShareFileDialog AppShellGate; do grep -c "$w" STRUCTURE.md; done` — каждое ≥ 1 (AC-2);
  - `for w in DepartmentFileShare signed_url hr/0049 logmask bareRoutes company_required window.location.origin; do grep -cF "$w" CLAUDE.md; done` — каждое ≥ 1 (AC-3);
  - `git diff --stat` — только три файла.
- [ ] **Step 5: Commit:**
  ```
  docs: файлы отдела — ссылки, «Поделиться», предпросмотр (API.md, STRUCTURE.md, CLAUDE.md)

  Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
  ```

---

### Итог волны (контроллер)

- [ ] Точки контроллера пройдены: К-1 (числа пробного замера — в строке R2.4, оба новых чанка в нём есть), К-2 (сборка с подключённым `FilePreview` и снимок tsc — до старта R2.6), К-3 (AC-12 R2.5 и AC-20 R2.6 в браузере — на чистом дереве, до R2.8). У R2.5 и R2.6 в `Plans.md` стоит `cc:完了 [<коммит>]`, а не `cc:WIP`. Итоговые числа бандла записаны в строку R2.4.
- [ ] Q-1 (спека §5): ответ владельца записан в строку R2.0. Вариант «Б» — правка спеки и новые задачи (ручка — A, экран R2.6б — B) после R2.6, до R2.8.
- [ ] Ревью всей волны свежим проверяющим (`superpowers:requesting-code-review` / `harness-review`). Исправления — отдельными коммитами в файлы задач, которым они принадлежат.
- [ ] `Plans.md`: все строки R2 — `cc:完了 [<коммит>]`. Пуш и PR — только по отдельной команде пользователя.
