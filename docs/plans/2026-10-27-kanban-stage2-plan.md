# Канбан-доски — этап 2 (Plans K2.1–K2.6): пошаговый план реализации

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** бэкенд досок — список досок, доски личная / отдела / проекта колонками по статусам с облегчёнными карточками, порядок карточек и перенос между колонками одной ручкой `move`, быстрое добавление карточки, право ставить задачи в доску проекта, признак «новая задача», сводка для профиля; фронт — только отметка «просмотрено» на `/tasks/:id`.

**Architecture:** ранги — таблица `BoardCardRank` и дробная индексация `services/board_rank.py` (наружу не отдаются); запись порядка — под замком доски `pg_advisory_xact_lock` и `FOR NO KEY UPDATE` задачи; чтение — `services/board_service.py` одной выборкой без `DISTINCT` (условия `Exists`, окна `RowNumber`/`Count` по статусу); перестановка — `services/board_move.py`; смена статуса — общая `task_service.change_status` для `move` и `PATCH`. Все ручки — пара `views_boards.py`/`urls_boards.py`.

**Tech Stack:** Django 5.2.7 / Python 3.14 (корневой `.venv`), pytest-django на Postgres `:55432`, React 18 + Vite + vitest.

**Spec:** [2026-10-27-kanban-stage2-spec.md](2026-10-27-kanban-stage2-spec.md) — правила §1, модель §2, задачи §3, проверки §5, решения S2-01…S2-30 §6. Над ней — [спека этапа 1](2026-10-21-kanban-stage1-spec.md) и [мастер-план](2026-10-21-kanban-boards-master-plan.md). Соответствие: Task N плана = Plans K2.N = раздел K2.N спеки (K2.6 — документация и закрытие).

**Как получен.** Черновик спеки проверен против кода тремя независимыми проверками (`harness-plan`, `team_validation_mode: subagent`): архитектура — 10 находок, безопасность — 9, тестируемость — 13; 5 критичных (взаимная блокировка `FOR UPDATE` при вставке рангов, повторяющиеся ранги при одинаковых соседях, бюджет запросов, `DISTINCT` по всей доске, ошибочное описание журнала `PATCH status`). Принятые — в спеке S2-18…S2-30.

## Global Constraints

- Ветка — `sanzhar` (дана пользователем); **веток не создавать**; коммиты локальные, пуш — только по команде пользователя.
- Команды бэкенда — из `backend/`: `../.venv/Scripts/python.exe -m pytest …`, `../.venv/Scripts/python.exe manage.py makemigrations --check --dry-run`. Postgres — `docker compose -f docker-compose.test-local.yml up -d db` (`:55432`). Один прогон pytest за раз; дольше 10 минут — `nohup bash <скрипт> > <лог> 2>&1 &` в каталоге сессии.
- Соседи — только через `apps.<x>.interface` (`test_app_isolation`); `hr` — `from apps.hr import interface as hr` (модуль, тесты подменяют атрибут).
- Ручки — `api_view(module="tasks", level="read"|"write")`; **все новые ручки — в `urls_boards.py`, их вьюхи — в `views_boards.py`** (сторож `apps/access/tests/test_gate.py` сопоставляет файлы по имени); `urls.py` подключает `urls_boards` через `include`; диспетчеры — только ветвление по `request.method`.
- Ошибки — `htqweb.errors.DomainError(code, message, status=…)`; коды — спека §1. `board_order_stale` — одно тело на все причины, без `details`.
- Блокировка задачи — `select_for_update(no_key=True)`; замок доски — `board_rank.lock_board` (двухаргументный `pg_advisory_xact_lock`), всегда **до** блокировки задачи.
- Ранг наружу не отдаётся (ни в ответах, ни в ошибках).
- Миграции `tasks/0028`, `0029` — expand; на стенде затем `docker exec htqweb-local-backend-web-1 python manage.py migrate_companies`, `tenancy_status` до и после.
- Ответы создания и карточки (`build_detail`) не меняются — `test_contract_parity` без правок; `seen_at` наружу не отдаётся.
- Уведомления задач — как сейчас, синхронно через `task_service._notify` (рассылка участникам — этап 3).
- «Сегодня»/«сейчас» в тестах — `monkeypatch.setattr(timezone, "localdate", …)` и `…"now"` (freezegun нет).
- Фронт: `npx tsc --noEmit -p tsconfig.app.json` — не больше 148 (снять базу в Task 5); ошибки — правило `uxContract.test.ts`.
- Коммиты — по-русски, `feat(tasks):`/`fix(tasks):`/`refactor(tasks):`/`docs(tasks):`, в конце `Co-Authored-By: Claude Opus 5.5 (1M context) <noreply@anthropic.com>`.
- Стенд: `docker compose -f docker-compose.test-local.yml up -d --build`; данные — `seed_hr_demo`, `seed_tasks_demo`, `bpp_assign_roles` (`--company hi-tech-group`); HTTP — изнутри контейнера (`X-HTQ-Company: group`, вход полем `email`, пароль `demo12345`), `MSYS_NO_PATHCONV=1` для путей `docker exec` из Git Bash; подотделы и доски на стенде заводятся скриптом (их там нет).

## Review Focus

1. **Ни одна ручка этапа не раскрывает невидимое:** чужая личная задача не попадает ни на одну доску и в сводку; на доске проекта сотрудник видит только видимые задачи; ранги наружу не уходят; 409 одинаков. Тест — Task 2, Task 3.
2. **Порядок карточек целостен:** две вставки в одну щель дают разные ранги; равные ранги не дают вечного 409; материализация не трогает ниже якоря; параллельные `move` на соседних досках не блокируют друг друга. Тест — Task 1, Task 3.
3. **Права:** ОД и ГД только читают (`move` — 403, быстрое добавление в чужой отдел — 403, в доску проекта по узлу — 403); глава переставляет задачи поддерева; флаги `can` совпадают с исходом ручек. Тест — Task 2, Task 3, Task 4.
4. **Число запросов доски не растёт с числом карточек.** Тест — Task 2.
5. **`PATCH status` теперь пишет журнал, остальное поведение `PATCH` прежнее.** Тест — Task 3.

---

### Task 1: Ранги, таблица, замок доски, `FOR NO KEY UPDATE` (Plans K2.1)

**Files:**
- Create: `backend/apps/tasks/services/board_rank.py`, `backend/apps/tasks/migrations/0028_board_card_rank.py`
- Modify: `backend/apps/tasks/models.py` (`BoardKind`, `BoardCardRank`), `services/task_service.py` (`update_task`, `claim` — `no_key=True`), `services/transfer.py` (`no_key=True`)
- Test: `backend/apps/tasks/tests/test_board_rank.py`, `test_board_ranks_db.py` (новые)

**Interfaces — Produces:** `board_rank.between(a, b)`, `spread(n, after=None)`, `MAX_LEN`, `lock_board(kind, board_id)`, `column_order(kind, board_id, status, base_q) -> list[(task_id, rank|None)]`, `materialize_through(kind, board_id, order, upto_index)`, `rebalance(kind, board_id, order)`, `place(kind, board_id, task_id, rank)`; модель `BoardCardRank`.

- [ ] **Step 1: Тесты (красные).** `test_board_rank.py` — спека §5 (чистые функции, свойство-тест 500 вставок, `random.Random(20261027)`). `test_board_ranks_db.py`: `materialize_through` даёт ранги только до якоря и не трогает ранжированные; `rebalance` сохраняет порядок и выравнивает длину; `place` вставляет и перезаписывает; `lock_board` вызывает двухаргументную форму (`CaptureQueriesContext`, текст запроса).
- [ ] **Step 2:** `../.venv/Scripts/python.exe -m pytest -q apps/tasks/tests/test_board_rank.py apps/tasks/tests/test_board_ranks_db.py` — красные.
- [ ] **Step 3: Модель и миграция** — спека §2: `rank = CharField(max_length=64, db_collation="C")`, `UniqueConstraint(fields=["board_kind","board_id","task"], name="uq_board_card_rank")`, без индекса по рангу (S2-24); `makemigrations tasks` → переименовать в `0028_board_card_rank`.
- [ ] **Step 4: `board_rank.py`.** Алфавит `0-9A-Za-z` (порядок байтов совпадает с коллацией `"C"`); `between` — классическая дробная индексация по цифрам base-62 с удлинением, без завершающего `0`; `spread` — равномерные ранги длины `ceil(log62(n+1))+1` после `after`; замок — `SELECT pg_advisory_xact_lock(%s, hashtext(%s))` с константой пространства (`0x4B414E42`, «KANB») и строкой `"<schema>:<kind>:<id>"` (схема — `htqweb.tenancy.context.schema_for(current_company_or_none())`, без компании — `"public"`); `materialize_through` — `bulk_create(…, ignore_conflicts=True)`; `rebalance` — `bulk_update(fields=["rank"])` после `spread`.
- [ ] **Step 5: `no_key=True`** в `update_task`, `claim`, `transfer` (S2-22).
- [ ] **Step 6:** прогон шага 2 + `apps/tasks/tests/test_claim.py apps/tasks/tests/test_transfer.py apps/tasks/tests/test_tasks_api.py` — зелёные; `makemigrations --check --dry-run` чист.
- [ ] **Step 7: Коммит** — `feat(tasks): ранги карточек досок и замок доски (канбан K2.1)`.

---

### Task 2: Чтение досок (Plans K2.2)

**Files:**
- Create: `backend/apps/tasks/services/board_service.py`, `backend/apps/tasks/views_boards.py`, `backend/apps/tasks/urls_boards.py`
- Modify: `backend/apps/tasks/urls.py` (`include`), `services/task_service.py` (`participant_exists_q`, `visibility_exists_q`, `can_edit`/`can_progress` на `.all()`), `schemas.py` (`BoardOut`, `BoardColumnOut`, `BoardCardOut`, `BoardsListOut`), `tests/org_fixtures.py`
- Test: `backend/apps/tasks/tests/test_boards_api.py` (новый)

**Interfaces — Produces:** `GET boards/`, `boards/personal`, `boards/departments/<id>`, `boards/projects/<id>`; `board_service.resolve_board(kind, id, scope) -> Board` (404/503), `board_base_q(board, scope)`, `build_board(board, scope, filters)`, `build_cards(tasks, board, scope) -> list[dict]` (для K2.3–K2.5), `can_reorder(task, board, scope)`; `task_service.participant_exists_q(user_id)`, `visibility_exists_q(scope)`.

- [ ] **Step 1: Фикстуры** `org_fixtures.py` — спека §5: неактивный отдел (`it.old`), `make_board(…, owner_id=…)`, `make_label`, `add_comment`, `add_attachment`, `add_delegate`, `add_watcher`, `make_tasks(n, **fields)` (`bulk_create` + ключи), `elevated_token()`, глава чужого отдела уже есть (`HEAD_OPS`). Прогон `apps/tasks/tests/test_board_visibility.py apps/tasks/tests/test_head_rights.py` — зелёные (фикстуры не ломают этап 1).
- [ ] **Step 2: Тесты (красные)** `test_boards_api.py` — спека §5 «`test_boards_api.py`», по одному утверждению на тест; флаги — параметризованная таблица `(пользователь, доска) → (can.status, can.reorder)` со сверкой с исходом `PATCH status` (а `move` — в Task 3); `test_board_query_count_flat` — разогрев, затем `CaptureQueriesContext` для 5 и 150 карточек: `len(q150) == len(q5)` и `len(q5) <= BOARD_QUERY_CAP` (константа — по измерению на шаге 6).
- [ ] **Step 3:** `../.venv/Scripts/python.exe -m pytest -q apps/tasks/tests/test_boards_api.py` — красные.
- [ ] **Step 4: `task_service`.** `participant_exists_q(u)` — `Q(assignee_id=u) | Q(reporter_id=u) | Q(supervisor_id=u) | Exists(TaskAssignee…) | Exists(TaskDelegate…) | Exists(TaskWatcher…)`; `visibility_exists_q(scope)` — формула `visibility_q` с ним (сама `visibility_q` и `filtered_tasks` не меняются); `can_edit`/`can_progress` — `any(d.user_id == u for d in task.delegates.all())`, то же для `assignees` (S2-26). Прогон `test_head_rights.py test_detail_can.py test_permissions.py` — зелёные.
- [ ] **Step 5: `board_service`** — спека §K2.2, «Сборка»: условие доски §1; фильтры — `Exists`; `.defer("description")` + `has_description=~Q(description="")`; `rank=Subquery(BoardCardRank…[:1])`; `Window(RowNumber(), partition_by=[F("status")], order_by=[F("rank").asc(nulls_last=True), F("created_at").desc(), F("id").desc()])` и `Window(Count("*"), partition_by=[F("status")])`, `.filter(row_number__lte=200)`; prefetch `labels, assignees, delegates, watchers, department_links`; счётчики комментариев и вложений — по одному `values("task_id").annotate(Count)` (или один `UNION`); имена — `hydration.user_briefs`/`department_briefs`. Карточка без ключа `rank`. `my_role`, `relation`, `is_new` (на этом шаге — всегда `false`; признак — Task 5).
- [ ] **Step 6: Ручки** `views_boards.py`/`urls_boards.py` (обе записи пути), разбор фильтров (422 по спеке); `hr` выключен — 503 доски отдела, `fallback("tasks.board_service.hr_unavailable", …, expected=True)` в `boards/`. Измерить число запросов, записать `BOARD_QUERY_CAP` в тест.
- [ ] **Step 7:** прогон шага 3 + `apps/access/tests/test_gate.py apps/core/tests/test_app_isolation.py` + полный `apps/tasks` — новых упавших нет.
- [ ] **Step 8: Коммит** — `feat(tasks): доски личная, отдела и проекта — чтение (канбан K2.2)`.

---

### Task 3: Перестановка, `change_status`, перенос (Plans K2.3)

**Files:**
- Create: `backend/apps/tasks/services/board_move.py`
- Modify: `services/task_service.py` (`change_status`, `update_task` через неё), `services/transfer.py` (удаление `department`-рангов), `views_boards.py`/`urls_boards.py` (`tasks/<id>/move`), `schemas.py` (`BoardRef`, `MoveIn` с `extra="forbid"`, проверка `id` у `personal`)
- Test: `backend/apps/tasks/tests/test_move.py`, `test_change_status.py` (новые), `test_transfer.py` (новый тест)

**Interfaces — Consumes:** Task 1, Task 2. **Produces:** `POST tasks/<id>/move[/]`; `task_service.change_status(task, target, actor_id)`; `board_move.move(task_id, request, data) -> dict` (карточка).

- [ ] **Step 1: Тесты (красные)** — спека §5 «`test_move.py`», «`test_change_status.py`», перенос в `test_transfer.py`. Параллельные — по образцу `test_claim.py:89-110`: две разные задачи в одну щель; два `move` на досках `it` и `it.dev` над общими задачами в разном порядке (с `threading.Barrier`, таймаут 10 с — взаимная блокировка проявится как `DeadlockDetected`/таймаут).
- [ ] **Step 2:** `../.venv/Scripts/python.exe -m pytest -q apps/tasks/tests/test_move.py apps/tasks/tests/test_change_status.py apps/tasks/tests/test_transfer.py` — красные.
- [ ] **Step 3: `change_status`** — спека §K2.3; `update_task` зовёт её вместо прямого `apply_transition` + `_notify` (журнал `status` — новое поведение `PATCH`, S2-06); прежние тесты `PATCH` (`test_tasks_api.py`, `test_permissions.py`) — без правок, кроме тех, что считают строки журнала (перечислить в сообщении коммита).
- [ ] **Step 4: `board_move.move`** — порядок проверок и транзакция спеки §K2.3 (повтор прав на заблокированной строке, S2-28; чистая перестановка при том же статусе, S2-27; якорь, видимые соседи, материализация до якоря, ранг до следующей карточки полного порядка, перебалансировка при равных рангах и при `MAX_LEN`); ответ — `board_service.build_cards([task], board, scope)[0]`.
- [ ] **Step 5: Перенос** — в `transfer.transfer` после смены отдела: `BoardCardRank.objects.filter(task=task, board_kind="department").delete()`.
- [ ] **Step 6:** прогон шага 2 + `test_boards_api.py` (флаги `can.reorder` сверить с исходом `move`) + полный `apps/tasks` + `test_gate.py` — зелёные.
- [ ] **Step 7: Коммит** — `feat(tasks): перестановка карточек и смена статуса на доске (канбан K2.3)`.

---

### Task 4: Быстрое добавление и право ставить задачи в доску проекта (Plans K2.4)

**Files:**
- Modify: `services/task_service.py` (`can_create_on_project`, проверка в `create_task`/`update_task`), `services/board_service.py` (`create_statuses`, `place_new_card`), `views.py` (`_create_task` — поле `board`), `schemas.py` (`TaskCreate.board: BoardRef | None`)
- Test: `backend/apps/tasks/tests/test_quick_add.py`, `test_project_create_right.py` (новые)

**Interfaces — Produces:** `POST tasks/` с `board`; `task_service.can_create_on_project(project, scope) -> bool`; `board.can.create_statuses`.

- [ ] **Step 1: Тесты (красные)** — спека §5 «`test_quick_add.py`», «`test_project_create_right.py`»; таблица «пользователь × доска»: `create_statuses` == набор статусов, для которых `POST` вернул 201.
- [ ] **Step 2:** `../.venv/Scripts/python.exe -m pytest -q apps/tasks/tests/test_quick_add.py apps/tasks/tests/test_project_create_right.py` — красные.
- [ ] **Step 3: Право на проект** (S2-21) — после `roadmap_service.resolve_task_roadmap` по итоговому `project_id`; в `update_task` — при смене проекта; 403 `task_project_forbidden`. Пройти существующие тесты, создающие задачи с `project_id` не-`elevated` токеном: если такой тест противоречит S2-21 — дать вызывающему законное основание (член отдела доски или владелец), перечислить в коммите.
- [ ] **Step 4: `board` в создании** — спека §K2.4: 503 для отдела без `hr` → видимость доски → подстановка отдела/проекта **до** `origin_for_create` → противоречие 422 → статус из `create_statuses` → создание → `lock_board` → материализация неранжированной части окна → ранг после последнего → проверка «на доске» (иначе 422 и откат, `transaction.atomic`).
- [ ] **Step 5: `create_statuses`** в ответе доски — те же правила (функция одна для ответа и для `POST`).
- [ ] **Step 6:** прогон шага 2 + `test_boards_api.py test_contract_parity.py test_department_rules.py test_tasks_api.py` + полный `apps/tasks` — зелёные.
- [ ] **Step 7: Коммит** — `feat(tasks): быстрое добавление карточки и право ставить задачи в доску проекта (канбан K2.4)`.

---

### Task 5: «Новые» задачи, сводка профиля, `seen`, фронт (Plans K2.5)

**Files:**
- Create: `backend/apps/tasks/migrations/0029_assignee_seen_at.py`
- Modify: `models.py` (`TaskAssignee.seen_at`, частичный индекс), `services/task_service.py` (`assignee_seen_at`; `create_task`, `replace_assignees`, `_sync_primary_assignee`, `claim`), `services/board_service.py` (`is_new`, `new=1`, `personal_summary`), `views_boards.py`/`urls_boards.py` (`tasks/<id>/seen`, `boards/personal/summary`), `management/commands/etl_task.py` (шаг `seen_at`)
- Modify (фронт): `frontend/src/api/tasks.ts` (`markTaskSeen`), `frontend/src/components/tasks/TaskDetailRouter.tsx`; моки `@/api/tasks` в тестах страниц `/tasks/:id` (`src/pages/hr/__tests__/HRTaskDetailTransfer.test.tsx` и др. — найти `grep -rl "vi.mock('@/api/tasks'"`)
- Test: `backend/apps/tasks/tests/test_seen.py`, `test_migration_0029.py` (новые); `frontend/src/components/tasks/__tests__/TaskDetailRouter.test.tsx` (новый)

- [ ] **Step 1: Тесты (красные)** — спека §5 «`test_seen.py`», «`test_migration_0029.py`» (по образцу `test_migration_0027.py`: `transaction=True`, `MigrationExecutor`, возврат на лист в `finally`); ETL — проверка `seen_at` после переноса строки исполнителя.
- [ ] **Step 2:** `../.venv/Scripts/python.exe -m pytest -q apps/tasks/tests/test_seen.py apps/tasks/tests/test_migration_0029.py` — красные.
- [ ] **Step 3: Миграция** — спека §2, порядок `AddField` → `RunSQL` (обратная `noop`) → `AddIndex(condition=Q(seen_at__isnull=True))`.
- [ ] **Step 4: Запись признака** — `assignee_seen_at(user_id, actor_id)` во всех четырёх местах (S2-15); `etl_task` — `UPDATE` после перезаписи `assigned_at`.
- [ ] **Step 5: Чтение** — `is_new` (`Exists`), фильтр `new=1`, `POST tasks/<id>/seen` (`level="read"`, 204), `GET boards/personal/summary` (порядки спеки §K2.5, число запросов не растёт — тест как в Task 2).
- [ ] **Step 6:** прогон шага 2 + `test_boards_api.py test_claim.py test_tasks_api.py test_etl_task.py test_gate.py` + полный `apps/tasks` — зелёные; `makemigrations --check --dry-run` чист.
- [ ] **Step 7: Фронт.** База: `cd frontend; npx tsc --noEmit -p tsconfig.app.json 2>&1 | grep -c "error TS"` (ожидается 148). Тест `TaskDetailRouter.test.tsx` (красный): `markTaskSeen` вызывается один раз для `id` из адреса и в `<React.StrictMode>`; отклонённый промис не даёт необработанной ошибки. Реализация — спека §K2.5 (`useEffect` + `useRef`, `void markTaskSeen(id).catch(() => undefined)`); дополнить моки `@/api/tasks` соседних тестов. `npx vitest run src/components/tasks src/pages/hr src/lib/i18n`, `npm run lint` (изменённые файлы), `tsc` — не больше базы.
- [ ] **Step 8: Коммит** — `feat(tasks): новые задачи на личной доске, сводка профиля и отметка просмотра (канбан K2.5)`.

---

### Task 6: Документация, стенд, регрессия, ревью (Plans K2.6)

**Files:**
- Modify: `API.md` (раздел «apps.tasks»), `STRUCTURE.md` (§4.2), `CLAUDE.md` (абзац «Канбан-доски задач»), `Plans.md` (статусы фазы K)

- [ ] **Step 1: `API.md`** — `boards/`, `boards/personal`, `boards/personal/summary`, `boards/departments/{id}`, `boards/projects/{id}` (формат доски и карточки, фильтры, 200 на колонку), `tasks/{id}/move`, `tasks/{id}/seen`, поле `board` у `POST tasks/`, правило права на доску проекта (403 `task_project_forbidden`), журнал `status` у `PATCH`, коды спеки §1.
- [ ] **Step 2: `STRUCTURE.md` §4.2** — `board_rank.py`, `board_service.py`, `board_move.py`, пара `urls_boards`/`views_boards`, `BoardCardRank`, `TaskAssignee.seen_at`. **`CLAUDE.md`** — в абзац «Канбан-доски задач»: этап 2 сделан, ранги (`BoardCardRank`, наружу не отдаются, замок доски, `FOR NO KEY UPDATE`), `change_status`, право ставить задачи в доску проекта (сознательное изменение поведения), `seen_at`; пометка выкатки: `tasks/0028`, `0029` — шаг `migrate_companies`; `0029` заполняет `seen_at` у существующих назначений.
- [ ] **Step 3: Регрессия** (один прогон, `nohup`, ~55 минут): `apps/tasks apps/hr apps/access apps/project apps/tender/tests/test_roles.py apps/core/tests/test_app_isolation.py apps/core/tests/test_invariants.py apps/core/tests/test_platform_today.py apps/core/tests/test_metrics*` — зелёные или только `backend/ci-known-failures.txt`; фронт — `npx vitest run` (давние 9 падений вне канбана — хвост (6) фазы K — допускаются, новых нет), `tsc` по базе.
- [ ] **Step 4: Стенд** — `tenancy_status` до, `migrate_companies`, `tenancy_status` после (раскладка та же); скриптом изнутри контейнера: личная доска сотрудника (свои роли, `my_role`); ОД открывает доску чужого отдела (200) и пробует `move` (403); глава переставляет задачу подотдела и переводит её в «На проверке» (журнал `status`); быстрое добавление на доску своего отдела (карточка в конце колонки); задача, назначенная другим, — `is_new`, после `seen` — нет; в браузере открыть `/tasks/<id>` исполнителем — в журнале запросов один `POST …/seen`.
- [ ] **Step 5: `harness-review`** — Critical/Major исправить, повторное ревью по исправлениям; итоговое ревью проверяет и соседние ручки задач на утечку через новые таблицы (урок этапа 1).
- [ ] **Step 6: Коммит** — `docs(tasks): доски и порядок карточек, этап 2 канбан-досок (K2.6)`; статусы K2.1–K2.6 в `Plans.md` — `cc:完了` со ссылками на коммиты. Пуш и PR — по команде пользователя.
