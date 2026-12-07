# API Documentation — HTQWeb Platform

> **State: post-cutover (phase 11 complete).** The nine FastAPI microservices
> and the Django monolith that preceded them are both gone. One Django
> backend (Python 3.14, Django 5.2.7) now serves every domain behind a Vite
> dev proxy (`:3000`) or the nginx prod gateway (`:80`). Real-time chat over
> Socket.IO, served by the backend's ASGI process. One Postgres database:
> shared apps in schema `public`, the tenant apps (`hr`, `tasks`,
> `contracts`, `signoff`) in one schema per company (`co_<slug>`).

## Architecture

```
┌──────────────────────────────────────────────────────────────────────┐
│ Browser                                                               │
└─────────┬─────────────────────────────────────────────────────────────┘
          │  HTTP (no TLS in dev)
          ▼
┌──────────────────────────────────────────────────────────────────────┐
│ Edge                                                                  │
│   dev:  Vite dev server :3000   (frontend container, HMR)             │
│   prod: nginx :80               (frontend static + proxy)             │
└─────────┬────────────────────────────────────────────────────────────┘
          │  Proxy by URL prefix
          ▼
┌──────────────────────────────────────────────────────────────────────┐
│ One Django backend (Docker network — not directly user-reachable     │
│ in prod), same image, different `command` per process:               │
│                                                                       │
│   backend-web    :8000   gunicorn/WSGI — all of /api/*, /django-admin/,│
│                          static. Only this process migrates          │
│                          (`migrate_shared` — shared apps only) +     │
│                          seeds the admin account (RUN_BOOTSTRAP=1;   │
│                          migrations — RUN_MIGRATIONS=1)              │
│   backend-asgi   :8000   uvicorn/ASGI  — SSE /api/requests/v1/stream +│
│                          WebSocket /ws/ (messenger Socket.IO)         │
│   backend-worker         Celery worker (all domains' @shared_task)   │
│   backend-beat           Celery beat (django-celery-beat schedule)   │
│   flower         :5555   Celery monitoring UI                        │
└─────────┬────────────────────────────────────────────────────────────┘
          │
          ▼
┌──────────────────────────────────────────────────────────────────────┐
│ Postgres :5432 (direct — no pooling middleman in the request path)   │
│   public (shared apps) + co_<slug> per company (TENANT_APPS) +       │
│   holding (UNION ALL views). Table names are Django's own default    │
│   (<app_label>_<model>, e.g. hr_department, mail_emailaccount)       │
│   PgBouncer :6432 kept for host tooling only, not live traffic       │
│ Redis :6379  (cache, Celery broker/results, SSE pub/sub bridge)      │
│ Loki :3100, Grafana :3002 (prod :3001), Prometheus :9090             │
└──────────────────────────────────────────────────────────────────────┘
```

Domains are Django apps under `backend/apps/`: `users`, `hr`, `tasks`,
`approvals` (mounted at `/api/requests/`), `cms`, `media_files` (mounted at
`/api/media/`), `mail` (mounted at `/api/email/`), `messenger`, `contracts`,
`signoff`, `conference`, `companies` (the group's company registry) and
`access` (roles and permissions), plus `core`
(health checks + the service registry, no domain of its own). Each domain's
URLs live in `apps/<domain>/urls.py` — that is now the source of truth this
document is checked against, not a FastAPI router. See
[STRUCTURE.md](STRUCTURE.md) §3 and [backend/README.md](backend/README.md)
for the app anatomy.

## Access URLs (test stack — `docker compose -f docker-compose.test-local.yml up -d --build`)

The Vite dev server binds `0.0.0.0:3000` with `allowedHosts: true`, so any
of the following work identically over **plain HTTP**:

- `http://localhost:3000`
- `http://127.0.0.1:3000`
- `http://192.168.31.88:3000`         ← LAN
- `http://26.162.180.192:3000`        ← LAN/VPN

> ⚠️ **If you see `ERR_SSL_PROTOCOL_ERROR`** on those URLs, your browser
> cached an HSTS entry from a previous TLS-enabled run of Vite and is now
> forcing `https://`. Vite cannot un-set HSTS over plain HTTP — clear it
> manually:
> 1. `chrome://net-internals/#hsts` → **Delete domain security policies**
>    → enter each affected hostname (`localhost`, `127.0.0.1`,
>    `192.168.31.88`, `26.162.180.192`) → **Delete**.
> 2. Or open in Incognito (HSTS isn't applied there) → confirm HTTP works.
> 3. Then go back to the regular tab and reload — HTTP should stick.

> ⚠️ **`{"detail":"Not Found"}`** typically means the request is missing its
> domain prefix. Use the routing table below — every canonical prefix is
> `/api/<domain>/v1/...`, and it now always resolves to the same backend.

The backend's own ports are also reachable directly in dev (both published
by `docker-compose.yml`): `:8000` (WSGI — `backend-web`), `:8001` (ASGI —
`backend-asgi`). Vite's proxy only forwards `/api/*` and `/ws/*` — hitting
`/health/` bare (not under `/api/`) against `:3000` will 404 from Vite
itself; hit `:8000`/`:8001` directly for that, or use the gateway-level
`/health` (nginx, prod) described below.

## Production access (nginx :80)

`docker compose --profile production up -d` brings up nginx on
`:80`. Same routing table, but the Vite dev server isn't running. `sfu` и
`webtransport` профиля не требуют — они поднимаются вместе с остальным
стеком в обоих режимах.

---

## Routing table

Source of truth: [infra/nginx/default.conf](infra/nginx/default.conf) (two
upstreams — `backend` for WSGI, `backend_asgi` for ASGI — plus
longest-match `location` blocks). In dev, `frontend/vite.config.ts` mirrors
the same split via one `VITE_BACKEND_TARGET` (WSGI) +
`VITE_MESSENGER_WS_TARGET` (ASGI); the per-domain `*ServiceTarget` variable
names in that file are historical — every one of them now points at the
same backend.

| Prefix                              | Backed by         | Notes                                        |
|-------------------------------------|--------------------|-----------------------------------------------|
| `/`, `/login`, `/register`, `/admin/users`, `/admin/chats`, … | Frontend SPA  | All other paths fall through to React Router |
| `/api/requests/v1/stream`           | `backend_asgi`     | SSE, exact match, unbuffered, 3600s timeout — **before** the general `/api/` rule |
| `/api/hr/v1/public/`                | `backend` (WSGI)   | Public org-chart-by-token, strict rate limit, no auth |
| `/api/email/v1/webhooks/`           | `backend` (WSGI)   | Gmail Pub/Sub + Graph + Mailcow push — **no** rate limit |
| `/api/media/v1/files/` (POST)       | `backend` (WSGI)   | Upload — hard size/rate limit, buffering off |
| `/api/media/`                       | `backend` (WSGI)   | Read/metadata + edge cache of public variants |
| `/api/files/v1/`                    | `backend` (WSGI)   | Файловая подсистема ТЗ §21: `client_max_body_size 21M`, зоны `files_upload` (только POST) + `api_general`, 413 — JSON `E-FIL-02` вместо HTML nginx |
| `/api/users/v1/*`                   | `backend` (WSGI)   | Auth, profile, registrations, items, admin   |
| `/api/hr/v1/*`                      | `backend` (WSGI)   | Employees, departments, vacancies, time      |
| `/api/tasks/v1/*`                   | `backend` (WSGI)   | Tasks, calendar, sequences, attachments      |
| `/api/requests/v1/*`                | `backend` (WSGI)   | Approvals: forms, instances, projects, stats, reference sources |
| `/api/messenger/v1/*`               | `backend` (WSGI)   | Rooms, messages, keys (E2EE), attachments    |
| `/api/email/v1/*`                   | `backend` (WSGI)   | OAuth (Google/Microsoft), Mailcow, mailboxes |
| `/api/cms/v1/*`                     | `backend` (WSGI)   | News, categories/tags, contact-requests, ConferenceConfig |
| `/api/contracts/v1/*`               | `backend` (WSGI)   | Budgets, counterparty registry, agreements   |
| `/api/signoff/v1/*`                 | `backend` (WSGI)   | Approval routes + running approvals — **not** `apps.approvals` (`/api/requests/v1`) |
| `/api/conference/v1/*`              | `backend` (WSGI)   | История видеоконференций, записи, протокол — **не** `/api/cms/v1/conference/*` (там конфиг SFU и приглашения) |
| `/api/project/v1/*`                 | `backend` (WSGI)   | «Проект» модуля БЗО: проекты, участники, проектная структура |
| `/api/refdata/v1/*`                 | `backend` (WSGI)   | Общие справочники БЗО: страны, валюты, курсы, НДС, МРП, ед. изм., статьи |
| `/api/notifications/v1/*`           | `backend` (WSGI)   | Центр уведомлений: лента, прочтение, каналы доставки |
| `/api/bpp/v1/*`                     | `backend` (WSGI)   | Модуль БЗО: бюджеты, заявки, план закупок, договоры, счета, выписки, альтернативы, KPI. Подмодули `budgets`/`requests`+`plan`/`agreements`/`invoices`/`bank`/`alternatives`+`kpi`/`accountable` выключаются отдельно. `history/<тип>/<id>` — журнал изменений документа |
| `/api/tender/v1/*`                  | `backend` (WSGI)   | Тендерный модуль закупок: заявки на закуп, тендеры, участники, портал поставщика `supplier/<token>` (без JWT, своя локация nginx `^~ /api/tender/v1/supplier/`) ([мастер-план](docs/plans/2026-10-06-tender-master-plan.md)) |
| `/api/payroll/v1/*`                 | `backend` (WSGI)   | «Начисления»: кадровые документы с деньгами, переданные в бухгалтерию, — отметки бухгалтера, авансовый отчёт, реестр ([план](docs/plans/2026-11-20-hr-docs-accounting-plan.md), этап B) |
| `/ws/`                              | `backend_asgi`     | Messenger Socket.IO, mounted at `ws/messenger/socket.io` |
| `/ws/sfu/`                          | `sfu` (mediasoup)  | WebRTC signalling for `/conference` — not Django. JWT обязателен: подпротокол `htqweb.jwt`, `Authorization: Bearer` или `?token=` (иначе 401 на upgrade) |
| `:4433/udp` (в обход nginx)         | `webtransport`     | QUIC-сигналинг того же SFU: браузер ходит прямо на UDP-порт, nginx его не проксирует. Токен — в `?token=` |
| `/api/admin/v1/*`                   | `backend` (WSGI)   | Infrastructure panel — **admin-only**, see the section below |
| `/django-admin/`                    | `backend` (WSGI)   | Django's own admin, session-authenticated (see Authentication) |
| `/static/`                          | `backend` (WSGI)   | `collectstatic` output |
| `/grafana/`, `/prometheus/`         | grafana / prometheus | Observability — see below |

`/sqladmin/*` and `/mongo-admin` are **gone** — there is no nginx location
for either anymore (the old sqladmin aggregator and AdminJS panel were
deleted with the FastAPI services). Database administration is now
`/django-admin/`.

### Temporary compatibility aliases

Vite dev/preview and nginx rewrite cached old frontend paths to canonical
domain prefixes. Examples:

| Old path | Canonical path |
|----------|----------------|
| `/api/token/*`, `/api/register/*`, `/api/items/*` | `/api/users/v1/...` |
| `/api/v1/profile/*`, `/api/pending-registrations/*` | `/api/users/v1/...` |
| `/api/news/*`, `/api/contact-requests/*`, `/api/v1/contact-requests/*` | `/api/cms/v1/...` |
| `/api/calendar-events/*` | `/api/tasks/v1/calendar/...` |
| `/api/calendar-timeline/*` | `/api/tasks/v1/calendar/timeline/...` |
| `/api/media/v1/{not files}/*` | `/api/media/v1/files/...` |
| `/api/users/*`, `/api/hr/*`, `/api/tasks/*`, `/api/cms/*`, `/api/email/*`, `/api/messenger/*` without `/v1/` | matching `/api/<domain>/v1/...` |

Unknown `/api/*` returns JSON 404. Legacy `/media/*` returns JSON 410.

---

## Authentication

### Issue token (login)

```
POST /api/users/v1/token/
Content-Type: application/json

{ "email": "<email_or_username>", "password": "..." }
→ 200 { "access": "<jwt>", "refresh": "<jwt>", "token_type": "Bearer" }
→ 401 { "detail": "Invalid credentials" }       # неизвестный логин, неверный пароль,
                                                  # неактивная учётка с неверным паролем — ответ один
→ 401 { "detail": "Account is not activated" }   # status != ACTIVE, ТОЛЬКО при верном пароле
→ 429 { "detail": "...", "code": "E-AUTH-LOCKED", "fields": [] }   # + Retry-After: <секунды>
```

**Блокировка входа (D-S7-3).** После `AUTH_LOCKOUT_THRESHOLD` (5) неудач по одному
логину за `AUTH_LOCKOUT_SECONDS` (900) вход по нему закрыт на столько же секунд:
429 `E-AUTH-LOCKED` с заголовком `Retry-After`, даже при верном пароле. Логин —
адрес без учёта регистра (и без пробелов по краям) либо имя пользователя как есть.
Под блокировкой войти нельзя; её снимают смена пароля и `manage.py auth_unlock <логин>`
(или истечение 15 минут), а успешный вход до блокировки лишь сбрасывает счётчик
неудач. `token/refresh/` не блокируется. 429 без `code` — лимит nginx по IP, не блокировка.
Порог `0` (умолчание в compose, пока блокировку не включили после окна выкатки) —
блокировки нет. Недоступный кэш блокировку отключает (вход работает).

JWT claims (HS256 with `JWT_SECRET`, issuer `htqweb-auth` — unchanged from
the FastAPI generation, even though there's no separate user-service
anymore):
```
{ sub, user_id, username, email, is_staff, is_superuser, is_admin,
  company, token_type: "access" | "refresh", iat, exp, iss }
```
`is_admin = is_staff OR is_superuser`. `company` is the slug of the company
the token was issued for — the request's company (`X-HTQ-Company`;
membership required, otherwise login/refresh answer 403 and issue no
token — with one exception: an archived company issues a token to a
superuser only, membership or not, and to nobody else, members included;
see [the archive spec](docs/plans/2026-09-25-archive-read-only-spec.md));
without the header — the user's default active company
(`apps/users/views.py::_company_slug_for_token`,
`htqweb/authn/jwt.py::_base_claims`). A refresh token carries only `sub`,
`user_id`, `iss` plus the type/time claims. `apps.users` (`htqweb/authn/jwt.py`)
both issues and validates every token, in-process, for every app — no
introspection round-trip, no separate identity service.

### Authorization — one rule: JWT + company + `module × level`

Stated once here; the per-domain tables below do **not** repeat it per row.

1. **JWT** (`Authorization: Bearer`) — every `/api/*` route unless marked
   *Public* / `auth=None`.
2. **Company context** — `X-HTQ-Company: <host label>` (nginx sets it from the
   subdomain; the SPA and any client on a subdomain gets it for free). Since
   block I.2 the label is the company's short alias `Company.subdomain`
   (`htq`, `hts`, `keg`, `group`) or, for a company **without** an alias, its
   slug — `apps.companies.interface.resolve_host_label`. Each company has one
   canonical host: the slug-host of a company that has an alias answers
   **404**, same as an unknown label. From there on everything uses the slug
   (schema, token claim, role assignments). The bare domain carries no company:
   the SPA sends a signed-in user to `/companies/choose` there. The
   token's `company` claim must equal the header's company, otherwise
   **403** — a subdomain is trivial to spoof, a signature is not. Switching
   company means moving to that company's host: the SPA there has no access
   token of its own (it is per-origin) and exchanges the refresh token, kept
   in a cookie on the parent domain, for one issued for that company
   (`frontend/src/lib/auth/sessionRestore.ts`, `companySwitch.ts`) — no
   second login. Both login and refresh refuse (**403**) a company the user
   has no `CompanyMembership` in.
3. **Module × level** — a route declared `api_view(module="<m>",
   level="read"|"write"|"admin")` asks `apps.access` for the caller's level
   on that module *in the request's company* and answers **403** when it is
   below the declared one. The level is the projection of the caller's roles
   (`GET /api/access/v1/me` → `permissions[<m>].level`), computed from
   `PositionRole` (roles of the position they hold, incl. inherited from a
   serving ancestor company) plus personal `RoleAssignment`. **Without a
   company context the level is `none` for everyone but a superuser** — the
   only free pass left; `is_staff`/`is_admin` alone open nothing.
   `admin=True` on a route is the platform-admin predicate and is checked
   in addition, not instead.
4. **Finer than the level** — inside a route the domain may check a single
   function-registry node (`apps/hr/rbac.py::NodeAccess.has`, e.g.
   `hr.employees` with flag `delete`), because the module level aggregates
   over the whole subtree (`hr-senior` reaches `admin` on `hr` through
   `delete` on org/staffing/calendar without being allowed to delete
   employees). Such checks answer 403 with the domain's own detail — in
   `hr` most often `{"detail": "Missing permission: <old key>"}`, where the
   key is the legacy permission name the node check was asked for (e.g.
   `hr.calendar.manage`), not `<node>.<flag>`. The *scope* of a grant (`department` vs `company`,
   `/me` → `permissions[<m>].scope`) narrows the data a read returns
   (employee list of one's own department), not the route's availability.

**Which routes carry the gate.** Every route of the five apps `hr`, `users`,
`companies`, `access` and `tasks` — enforced by the inverted guard in
`apps/access/tests/test_gate.py` (every route outside the registry must carry
`module=`, always with an explicit `level=`) — except the ones listed in the
self-service registry `apps/access/self_service.py`, each with a declared
reason: `self` (returns strictly the caller's own data, e.g.
`GET /api/hr/v1/employees/me`, `/api/users/v1/profile/me`,
`GET /api/companies/v1/me`), `open` (a company-wide reference such as
`GET /api/hr/v1/org/tree`, deliberately readable by any signed-in employee) or
`scoped` (protected by its own non-role check — one's own department's files,
being the approver of a given identity request; the platform operations of
`companies` — archive, restore, revoking a membership — which only a
superuser may call: `admin=True` plus `is_superuser` in the method). Those
three share one decorator factory, `platform(...)` in
`apps/companies/views.py`, and the registry lists the factory once
(`"platform": "scoped"`) — so **any new route put on `@platform` becomes
`scoped` automatically** and must call `deny_unless_platform_admin` first,
like the three existing ones; the guard cannot tell it apart. The
destructive `hr` routes that used to be open to anyone signed in
(`DELETE /vacancies/{id}/`, `/applications/{id}/`,
`/time-tracking/entries/{id}/`, `/documents/{id}/`) are gated at `hr: admin`
— the third deliberate exception of block I; creating and editing those
resources stays open. `contracts` and `signoff` are **not** gated yet —
their owners add `api_view(module=…)` themselves (roadmap §6.2/6.3); until
then they follow the older "read = JWT, write = admin / explicit
permission" wording in their own sections.

The seeded roles: `platform-admin` (`access/migrations/0002`);
`employee-basic` (`0004` — profile, messenger, conference (join only), mail,
tasks, calendar, news, requests), granted to a new member together with the
membership (`membership_service.grant_membership` →
`access.interface.ensure_basic_role`) and to members that existed at rollout
by `manage.py access_backfill_basic`; `hr-junior` (hr: read, own department),
`hr-middle` (hr: write, own department), `hr-senior` and `hr-lead` (hr:
admin, whole company) — `0005`, sub-node denies `0008`. Positions get
them through `PositionRole` (`PUT /api/access/v1/positions/{id}/roles`, or
`manage.py access_backfill_positions` once, at rollout — a position whose
old explicit key list replaced its level preset gets a named role
`hr-custom-<slug>-<id>` instead of a level role).

What the rollout moves over, and what it deliberately doesn't:

- A named role belongs to its company (`Role.company_slug`, see
  `apps.access` below). Its nodes are the union of the flags of every listed
  key that maps to the node, so keys of one node **add up**: the role answers
  "yes" to a neighbouring old key of the same node whose flags it covers —
  the same property the level roles have.
- **Deliberate exception #4 of block I:** a position whose list holds only
  `contracts.*` keys gets no HR role at all. The old model let its holder
  into HR routes gated by the bare level (`HRAccess.has_access` was "a level
  OR any key"), though the list granted no HR key; the migration summary
  prints such positions as «явный список без кадровых ключей», and
  `contracts` keeps reading its keys from `Position.permissions` itself.
- The holder's HR card is found by `user_id` and then by the token's email,
  as the old resolver did. That cannot be used to claim someone else's card:
  self-registration is moderated — the account stays `PENDING` until an
  admin approves it (`/api/users/v1/pending-registrations/`), and login and
  refresh issue tokens to `ACTIVE` accounts only.
- Revoking a membership (`DELETE …/memberships/{user_id}`) leaves the user's
  `PositionRole`/`RoleAssignment` rows in place (customer decision). They are
  inert: without a membership neither login nor refresh issues a token for
  that company (`apps.companies.interface.user_may_enter_company`). Caveat:
  an access token issued before the revocation keeps working, with all its
  roles, until it expires (`JWT_ACCESS_TTL_MIN`, 60 min) — `api_view` checks
  the `company` claim, not the membership. That was already so before
  block I.2.
- A membership created in django-admin goes through
  `membership_service.grant_membership` too, so it gets `employee-basic` like
  every other path.

### Refresh token

```
POST /api/users/v1/token/refresh/
Content-Type: application/json

{ "refresh": "<jwt>" }
→ 200 { "access": "<jwt>", "token_type": "Bearer" }
→ 403 { "detail": "Forbidden" }   # X-HTQ-Company names a company the user has no membership in
```
The new access token is issued for the request's company, not for the one
the refresh token was first issued in (a refresh token carries no
`company`); without `X-HTQ-Company` — for the user's default company.

### Admin-session cookie — legacy, kept for contract parity, no live consumer

```
POST /api/users/v1/admin-session/login
Content-Type: application/x-www-form-urlencoded

username=admin&password=...&next=/sqladmin/
→ 303 Set-Cookie: admin_session=<jwt>; HttpOnly; SameSite=Lax; Path=/
       Location: /sqladmin/
POST /api/users/v1/admin-session/logout   →   { "ok": true } + clears cookie
```
This pair still exists (`apps/users/views.py::admin_login`/`admin_logout`,
ported byte-for-byte) and `htqweb.http.api_view` still accepts
`auth="admin_session"` for a route that wants it — but **its original
consumer, sqladmin, is gone**, and its default `next` still points at the
now-nonexistent `/sqladmin/`. `/django-admin/` (Django's built-in admin)
does **not** use this cookie; it authenticates with Django's own
session/login form against the same `User` model. Don't wire new code to
`admin_session` expecting it to gate `/django-admin/` — it doesn't.

### Bootstrap an admin user

The `backend-web` process seeds one automatically and idempotently on every
start (`RUN_BOOTSTRAP=1` → `docker-entrypoint.sh` → a `manage.py shell`
one-liner, after collectstatic and bucket creation). `RUN_BOOTSTRAP` is
separate from `RUN_MIGRATIONS` (which only gates `migrate_shared`) and is
`1` in all three compose files (a `${RUN_BOOTSTRAP:-1}` default in
`docker-compose.yml`/`test-env`, hard-coded in `test-local`), so the admin
is seeded even where migrations are off:
```
username=admin, password=admin12345, is_staff=is_superuser=True, status=ACTIVE
```
To create another admin by hand:
```bash
docker compose exec backend-web python manage.py createsuperuser
# or, to promote an existing user without Django's interactive prompt,
# use /api/users/v1/admin/users/{id}/ (PATCH, admin only) from an existing admin session.
```

---

## `apps.users` — `/api/users/v1`

### Profile

```
GET  /api/users/v1/profile/me        → ProfileResponse
GET  /api/users/v1/profile/          → ProfileResponse (alias)
PATCH /api/users/v1/profile/me       multipart/form-data → ProfileResponse
PATCH /api/users/v1/profile/         multipart/form-data → ProfileResponse
POST /api/users/v1/profile/change-password  { current_password?, new_password }
DELETE /api/users/v1/profile/avatar          → removes the current avatar
```
PATCH body fields: `display_name`, `firstName`/`first_name`, `lastName`/
`last_name`, `patronymic`, `bio`, `phone`, `settings` (JSON string), and
optional `avatar` (UploadFile — stored via `apps.media_files.interface`,
not forwarded over HTTP to a separate media service anymore).

`settings_patch` (JSON string, волна 5) — частичная правка `settings`: слияние по
ключам верхнего уровня, остальные ключи `settings` не меняются; значение `null`
или `[]` удаляет ключ. Белый список ключей — `services/profile_service.py::
SETTINGS_PATCH_KEYS`; сейчас один — `sidebar_hidden` (скрытые пункты сайдбара
профиля: список id по шаблону `^[a-z0-9][a-z0-9-]{0,63}$`, повторы убираются, не
больше 200; неизвестный ключ, не-JSON, не объект, неверный id — 400). Вместе с
полным `settings` в одном теле — 400 `settings and settings_patch are mutually
exclusive`. Запись — под блокировкой строки пользователя (`select_for_update`),
поэтому две вкладки не затирают друг другу ключи; один `settings_patch` кадровую
карточку не синхронизирует (`hr.interface.notice_user_profile_changed` не
зовётся). Какие пункты меню скрывать нельзя, решает фронт
(`components/profile/sidebarPrefs.ts`); права скрытие не меняет.

### Registration

```
POST /api/users/v1/register/                          { email, password, full_name }
GET  /api/users/v1/pending-registrations/             admin only
POST /api/users/v1/pending-registrations/{id}/approve/  → 204
POST /api/users/v1/pending-registrations/{id}/reject/   → 204
```

### Admin user management

```
GET  /api/users/v1/admin/users/                       admin only
PATCH /api/users/v1/admin/users/{id}/                 admin only
POST /api/users/v1/admin/users/{id}/set-password/     admin only
```

### Items (personal notes)

```
GET    /api/users/v1/items/
POST   /api/users/v1/items/                           { title, description }
GET    /api/users/v1/items/{id}/          (no bare-slash alias — not called that way by the frontend)
PATCH  /api/users/v1/items/{id}/
DELETE /api/users/v1/items/{id}/
```

### Options / picker

```
GET /api/users/v1/users/options/       any authenticated user — used by other domains' "assign to user" pickers
```

### Client-side error/event ingestion

```
POST /api/users/v1/client-errors/                     { message, stack, url, user_agent, ... }
POST /api/users/v1/client-events/                     { event, payload, ... }
```

### Page-view statistics (волна 6, п.4)

```
POST /api/users/v1/page-views                         { route }   → 204
```

Счётчик открытий страниц — по ШАБЛОНУ маршрута (`/tasks/:id`), не по адресу:
ни значений параметров, ни `?…`/`#…` клиент не шлёт. Белый список шаблонов —
`apps/users/page_routes.py`, копия фронтового
`frontend/src/lib/pageViews/pageRoutes.ts` (зеркало —
`apps/users/tests/test_page_routes_mirror.py`). `auth="jwt"` без гейта модуля,
в реестре самообслуживания — `self`; анонимный — 401. Без контекста компании и с
шаблоном не из списка — 204 без записи; больше `USERS_PAGE_VIEW_LIMIT` (120)
запросов в минуту на пользователя — 429; успех — 204. Запись — одна строка
`users_pageviewdaily` (`public`) на «день по поясу платформы × шаблон × компания ×
пользователь», `views + 1` одним `INSERT … ON CONFLICT … DO UPDATE`. Строки
старше 400 дней убирает `apps.users.tasks.purge_page_views` (Celery beat,
ежедневно 03:20 Asia/Almaty, data-миграция `users/0007`). Метрики
`htqweb_page_views_today`, `htqweb_page_users_today`, `htqweb_page_users_week` —
дашборд Grafana `htqweb-usage`. Шлёт фронтовый `PageViewTracker` (свой `fetch` с
`keepalive` мимо `api/client.ts`, отсев одного шаблона — 5 с). **Выкатка:**
`migrate_shared` (`users/0006`, `0007`) строго ДО нового кода — иначе запись
упадёт на отсутствующей таблице (сборщик метрик это переживает через
`fallback`); проверка — `manage.py showmigrations users`.

---

## `apps.hr` — `/api/hr/v1`

| Endpoint                                  | Method | Notes                          |
|-------------------------------------------|--------|---------------------------------|
| `/api/hr/v1/employees/`                   | GET, POST | Employee CRUD. Тело POST/PUT принимает опциональный `card_t2: {financial?, personal?, certs?}` — секции Т-2 пишутся в той же транзакции, посекционный RBAC `hr.card.<section>.edit`. Карточка с `user_id` делает учётку участником ТЕКУЩЕЙ компании с базовой ролью (как и привязка через `prefill/apply` и `bulk-import`) — без членства ею не войти. **Приказ о приёме** (волна 3, п.17, `services/hire_order_service.py`): `hire_order` — `{link_id}` (связать с приказом, заведённым раньше на кандидата) или `{create: true}`; ключа нет — то же, что создание; `{}`, оба ключа, `{create: false}`, лишний ключ — 422; у статуса `terminated` приказа нет и `link_id` не проверяется. Создание — приказ `hire` на новую карточку (оклад — из секции `financial`, без неё 0; основание «Создан автоматически при вводе сотрудника»), права на `hr.orders` не нужно. Связь — `view` и `edit` на `hr.orders`: без `view` — 409 `hire_order_unavailable` (как несуществующий), `view` без `edit` — 403 `hire_order_forbidden`; приказ — `kind=hire`, без сотрудника, не `rejected`, не отозванный, в области вызывающего, иначе 409 `hire_order_unavailable`; отдел или должность не совпали с карточкой — 409 `hire_order_mismatch`; любой отказ откатывает карточку (и удаление черновика). Связь пишет только `employee` приказа (`FOR UPDATE OF "hr_personnelorder"`), у зарегистрированного приказа заполняет сотрудника в журнале регистрации; связанный черновик отправляется на согласование, «на доработке» — нет, у утверждённого сразу пишется кадровая история. Отправка — после транзакции, её отказ карточку не откатывает. В ответе — ключ `hire_order` (`null` без приказа): `{id, state, linked, history_written, registration, error?}`, `history_written` — факт записи истории (в т.ч. приказ, утверждённый прямо на запуске), `error: {code, detail}` — только при `state != pending`, коды `route_not_configured\|route_unusable\|service_disabled\|submit_failed`. `discard_draft: true` (волна 3, п.16) — удалить черновик автора (`employees/draft`) в той же транзакции; без флага черновик цел |
| `/api/hr/v1/employees/draft`              | GET, PUT, DELETE | Черновик нового сотрудника (волна 3, п.16, `services/employee_draft_service.py`, модель `EmployeeDraft`, `hr/0050`): один на автора в компании, только свой (автор — из токена, параметра «чей» нет), право `create` на `hr.employees` (иначе 403). Без контекста компании — 403 `company_required` до любого SQL и до разбора тела. GET — `{draft: null \| {step, data, updated_at}}`; PUT `{step: 1…7, data: {form, card_t2?}}` заменяет черновик целиком (`step` — канонический шаг мастера: 1 учётка, 2 ФИО и контакты, 3 отдел и должность, 4 приём, 5 финансы, 6 личные данные Т-2, 7 проверка — не зависит от видимых шагов), поля формы и секций — белый список (`extra="forbid"`, пароль учётки не входит), тело больше 256 КиБ сырых байт — 422 до разбора; секции Т-2 (`financial`, `personal`) пишутся и отдаются только при `view`+`edit` их ключей, без права PUT их молча отбрасывает. DELETE — 204. ИИН, паспорт и оклад хранятся только здесь (в браузер — лишь в память окна), срока жизни у черновика нет |
| `/api/hr/v1/orders/hire-candidates`       | GET    | Приказы о приёме, заведённые на кандидата без карточки, под ФИО новой карточки (волна 3, п.17): `?last_name=&first_name=&middle_name=` → `{items: [{id, candidate_name, effective_date, created_at, approval_state, registration, position_id, position_name, department_id, department_title, can_link}]}`, новые первыми, не больше 20, оклада нет. Сравнение по словам: регистр, пробелы и `ё = е` не важны, порядок «Фамилия Имя [Отчество]», отчество не задано с одной из сторон — подходит; исключены `rejected` и отозванные (последний процесс `cancelled`, `signoff.interface.latest_process_states`; `signoff` выключен — не отсеиваются). Область — как у реестра приказов (по отделу приказа); без `view` на `hr.orders` — пусто, `can_link` — при `edit`; пустые фамилия или имя — пусто без запросов. ⚠️ SQL-отбор (регулярное выражение с `lower()` и `[:alpha:]`) верен только при `LC_CTYPE` базы, знающем кириллицу (`*.UTF-8` у libc или ICU): под `C`/`POSIX` приказы молча не находятся и мастер заводит второй. Проверка перед выкаткой: `SELECT datctype, datlocprovider, lower('ЖЁ') = 'жё' AS lower_ok, 'Ж' ~ '^[[:alpha:]]$' AS alpha_ok FROM pg_database WHERE datname = current_database();` — оба `t`, иначе стоп выкатки и вопрос владельцу |
| `/api/hr/v1/employees/{id}/`              | GET, PATCH, DELETE | `personnel_number` — табельный номер (с 19.11): уникален среди заданных, занятый — 409, `""` в PATCH снимает номер |
| `/api/hr/v1/employees/me`                 | GET    | Current user's own employee row |
| `/api/hr/v1/employees/me/card`            | GET    | Т-2 employee card (field-gated) |
| `/api/hr/v1/employees/{id}/card/t2`       | GET, PATCH | Секции Т-2 (`financial`, `personal`), посекционный RBAC. В `personal` с 19.11 — `citizenship_kind` (`kz\|foreign\|stateless\|kandas`): по нему личное дело подбирает документы иностранца; `birth_date` в будущем — 422 |
| `/api/hr/v1/employees/{id}/card/groups`   | GET, PUT | Анкета Т-2: `{education, experience, relatives}` — PUT заменяет присланные списки целиком; ключ `hr.employees.family`. Обучения здесь с этапа C учёта (22.11) нет — `employees/{id}/trainings`; непустой `trainings` в PUT (закэшированный старый экран) — 409 |
| `/api/hr/v1/employees/{id}/personnel-file` | GET, PATCH | Личное дело: реквизиты дела (`number` — уникален, `opened_at`, `categories` — МОЛ/NDA/совместитель/работа с несовершеннолетними/младше 18 лет/иностранец/дистанционный/медосмотр/диспансеры (блок 5 — медицинские справки 075/у, ПНД, НД, ПТД, хранятся вне дела, `in_file: false`), `marks` — отметки без файла, `note`), чек-лист перечня по четырём блокам со статусами `present\|missing\|none\|not_required\|done\|generated\|restricted`, «ведётся отдельно», кадровая история сотрудника. Перечень — `apps/hr/personnel_file/catalog.py`. Гейт `hr:read`/`hr:write` + область сотрудника (чужой отдел — 404) + узел `hr.personnel_file` (`view`/`edit`, `access/0030`). Чувствительные пункты (судимость, документы иностранца, изменение ПД) — только с `view` на `hr.employees.passport`, иначе `restricted` без документов. Номер занят — 409, неизвестная категория или отметка — 422. **Подбор по данным** (`personnel_file/profile.py`): `categories[]` — итог по каждой категории `{code, title, hint, selected, source: card\|military\|position\|manual\|null, reason, locked, personal, position_allowed}`; `file.categories` (и PATCH `categories`) — только ручные отметки, у `locked` они не действуют. `profile` — `{visible, gender, birth_date, age, age_at_hire, citizenship_kind, citizenship_text, citizenship_recognized, military_known, position_title, position_categories}`, значения — только при `visible` (`view` на `hr.employees.passport`). У пункта — `reason` (почему нужен) и `auto` (`military_record` — закрывается разделом «Воинский учёт», не отметкой). **Этап 5:** `archive` — `{state: open\|to_close\|closed\|archived, due_at, due, documents, sheets_total, sheets_missing, to_extract, extracted, rule}` (счёт — по видимым документам, подшиваемым в дело, без изъятых; `sheets_total: null` — не у всех указано число листов; `due_at` — год после закрытия), `storage` — `{permanent, label, basis, reason}` (п. 462 Перечня № 279-НҚ: «Постоянно» при поощрении из `PERMANENT_STORAGE_AWARDS`), `requisites` — `{nomenclature_index, keeper_unit}`. Дело в архиве — PATCH 409 |
| `/api/hr/v1/employees/{id}/personnel-file/{close\|reopen\|extract\|archive\|unarchive}` | POST | Закрытие и архив (этап 5, `personnel_file/archive.py`), тело `{on?: дата}`, ответ — всё дело. `close` — только уволенного (иначе и при увольнении в будущем — 409), по умолчанию дата увольнения, не раньше открытия; `reopen` — снять дату закрытия; `extract` — изъять из закрытого дела документы временного хранения (`archive_extract`), не раньше закрытия; `archive` — передать закрытое дело в архив (не раньше закрытия); `unarchive` — отменить передачу. Дата в будущем — 422. Дело в архиве не меняется ничем: PATCH дела и строк описи — 409, загрузка, версия и удаление файлов — 409 `E-FIL-06` (колбэк `can_modify` владельца). Узел `hr.personnel_file` (`edit`) |
| `/api/hr/v1/employees/{id}/personnel-file/entries/{entry_id}` | PATCH | Реквизиты документа дела для описи: `title` (заголовок в описи; пусто — название пункта), `doc_date`, `doc_number`, `sheets`, `extracted_at` (изъят перед архивом — только документ временного хранения и только из закрытого дела, иначе 422/409; `null` — вернуть в дело). Строку заводит загрузка файла дела (колбэк владельца `hr.employee`), снимает — его удаление. Дело в архиве — 409 |
| `/api/hr/v1/personnel-files`              | GET    | Реестр личных дел (пункт меню «Личные дела»): строка на сотрудника — ФИО, должность, отдел, номер и дата открытия дела, `missing`/`present` по правилам чек-листа (наличие файлов — пачкой, по запросу на тип), `dismissed`; этап 5 — `closed_at`, `handed_to_archive_at`, `archive_state`, `archive_due_at`, `archive_due`, `storage_permanent` (награды — одним запросом на выборку). Уволенные остаются. Область — как у списка сотрудников (свой отдел или вся компания), право — `view` на `hr.personnel_file`; чувствительные пункты без `hr.employees.passport` в счёт не идут |
| `/api/hr/v1/personnel-files/journal.xlsx` | GET    | Журнал учёта личных дел (хранится 75 лет, п. 485 Перечня № 279-НҚ): номер дела, ФИО, табельный номер, должность и отдел, даты открытия, закрытия и передачи в архив, срок хранения — в порядке открытия. Область и право — как у реестра |
| `/api/hr/v1/employees/{id}/personnel-file/t2.xlsx` | GET | Личная карточка Т-2 в xlsx: общие сведения, личные данные (`hr.employees.passport`), образование, стаж до приёма, обучение (модель `Training`, без денег) и семья (`hr.employees.family`), воинский учёт (`hr.employees.military`), приём/переводы/увольнение. Раздел без права в файл не попадает; текст — через `xlsx_safe.safe_cell` |
| `/api/hr/v1/employees/{id}/personnel-file/{cover\|inventory\|certification}.xlsx` | GET | Бланки для архива (этап 5, `personnel_file/exports.py`, A4, `xlsx_safe.safe_set`): обложка (п. 186–187 Правил № 236: организация, подразделение, индекс по номенклатуре, номер, заголовок, крайние даты, число листов, срок хранения, архивный шифр — пустые графы), внутренняя опись (Прил. 28: документы дела без изъятых в хронологии, номера листов подряд, «Итого N (прописью) документов»), лист-заверитель (Прил. 27: «подшито и пронумеровано N (прописью) листов»). Опись и заверитель — только с `view` на `hr.employees.passport` (в них все документы дела, иначе 403); обложку печатает любой, кто видит дело, число листов на ней — только с этим правом |
| `/api/hr/v1/employees/{id}/trainings`     | GET, POST | Обучение с деньгами — раздел 5 Т-2 (учёт по запросу ФД, этап C, `services/training_service.py`). GET — `{items, sees_money, edits_money, payroll_available}`; запись — `{id, course, organization, date_from, date_to, document, note, agreement_number, agreement_date, workoff_from, workoff_to, refund_rule (pro_rata\|none), money_hidden}` и при праве на деньги — `cost, payer (company\|employee\|shared), company_share, company_cost, payment (none\|invoice\|accountable\|reimbursement), invoice: {number, status, status_label, amount, paid, checked_at}, refund: {on, amount, dismissed}, payroll: {reimbursement, refund}`. Сведения и договор — ключ анкеты Т-2 (`hr.employees.family`), деньги — `hr.employees.salary` (`view` видит, `edit` пишет, иначе 403). `refund` — возмещение при увольнении датой `on` (уволен — его дата, иначе сегодня): доля компании × недоработанные дни отработки / все дни (ст. 118 ТК РК). Номер счёта — `СЧ-ГГГГ-NNNNNN` (иначе 422), статус подтягивается тихо из «Закупок и оплат» компании данных БЗО. Даты «с/по» и отработка — по порядку (422) |
| `/api/hr/v1/employees/{id}/trainings/{tid}` | PATCH, DELETE | Правка частичная (`null` у даты или суммы — очистить; `payer` «компания»/«работник» сам ставит долю 100/0, «пополам» — доля строго между 0 и 100, иначе 422). Пока позиция «Начислений» действует, стоимость, оплата и отработка не меняются, запись не удаляется (409) |
| `/api/hr/v1/employees/{id}/trainings/{tid}/refresh-invoice` | POST | Обновить статус счёта: нет номера — 409, счёт не найден — 404, «Закупки и оплаты» выключены — 503. Нужен `view` на `hr.employees.salary` |
| `/api/hr/v1/employees/{id}/trainings/{tid}/payroll` | POST, DELETE | В «Начисления» (`apps.payroll`): POST `{purpose: reimbursement\|refund, month: "ГГГГ-ММ"}` — возмещение работнику (начисление доли компании; только при оплате «Возмещение работнику») или удержание при увольнении (`refund`, только у сотрудника с датой увольнения; сумма — `refund` на эту дату; ноль или нет договора с отработкой — 409); DELETE `?purpose=` — отозвать, пока не начислено. Нужен `edit` на `hr.employees.salary` |
| `/api/hr/v1/employees/{id}/military`      | GET, PUT | Воинский учёт (раздел Т-2): `status` (`liable\|conscript\|not_liable`), категория запаса, звание, состав, ВУС, категория годности, МОВУ, спецучёт, военный билет, снятие с учёта. До первой записи — умолчания (`exists: false`). Узел `hr.employees.military` (`access/0031`: senior и lead), область сотрудника — как у карточки |
| `/api/hr/v1/employees/{id}/contracts`     | GET, POST | Трудовые договоры сотрудника (личное дело, этап 3). Ответ и любой правки, и чтения — `{personnel_number, contracts: [...], esutd_pending}`; договор — реквизиты, `kind` (ст. 30 ТК РК: `indefinite\|fixed_term\|specific_work\|replacement\|seasonal`), `probation_months` (0–6), `employment_type` (`main\|internal_part_time\|external_part_time`), `work_mode` (`on_site\|remote\|combined`), `effective_end_date` (с учётом продлений), `state` (`active\|upcoming\|expired\|terminated`), `esutd.conclusion`/`esutd.termination` — `{rule, deadline, registered_at, status: registered\|pending\|overdue, late, days}`, `amendments[]`. Срочному без даты окончания и бессрочному с ней — 422. Узел `hr.personnel_file`: `view` — читать, `edit` — писать; область сотрудника — как у карточки |
| `/api/hr/v1/employees/{id}/contracts/{contract_id}` | PATCH, DELETE | Правка (`null` — очистить), прекращение (`terminated_at`, `termination_basis`), отметки ЕСУТД (`esutd_registered_at`, `esutd_termination_registered_at`; дата в будущем или раньше подписания — 422). Отметка прекращения без даты прекращения берёт дату увольнения сотрудника. Внесённое в ЕСУТД не удаляется — 409 |
| `/api/hr/v1/employees/{id}/contracts/{contract_id}/amendments` | POST | Допсоглашение: `kind` (`change\|extension\|reinstatement`), продлению нужна `new_end_date` (бессрочный не продлевают — 422) |
| `/api/hr/v1/employees/{id}/contracts/{contract_id}/amendments/{amendment_id}` | PATCH, DELETE | Правка и отметка ЕСУТД допсоглашения; внесённое не удаляется — 409 |
| `/api/hr/v1/{orders\|bonuses\|awards\|reprimands\|leave-requests\|business-trips\|vacation-schedules}` | GET, POST | Кадровые документы (личное дело, этап 4): кадровые приказы, премии, поощрения без денег (`Award`, не согласуется), взыскания, заявления на отпуск, командировки, графики отпусков. GET — `{items, total, truncated, counts, totals, can_create, can_edit, can_delete, can_register, can_register_manual, sees_salary, edits_salary}`; отбор на сервере (схема `HrDocListQuery`): `?employee_id=`, `?department_id=`, `?date_from=&date_to=` (по главной дате типа, границы включительно), `?kind=` (у взыскания — тяжесть), `?state=draft\|pending\|approved\|rejected\|rework` (`draft` — вместе с «на доработке»), `?registered=yes\|no`, `?q=` (ФИО, основание и поля типа, регистрационный номер), `?payroll=none\|handed\|accrued` (только премии и командировки; выключенные «Начисления» — 503). Строк — до 500 (`truncated`), а `counts` (по состояниям) и `totals` (`count`, суммы денежных полей — премии, плановая стоимость командировок, оклады только при `sees_salary`, `days` — дни отпусков и командировок, границы включительно) считаются SQL по всему отбору. Строка — `{id, doc, url, title, date, subject_type, approval_state, editable, registration, journal, employee_*, personnel_number, …поля типа}`; `registration` — `{id, journal, journal_title, number, reg_date, label, manual}` или `null`, у зарегистрированного `editable: false`. У премий и командировок ещё `payroll` — позиция «Начислений» `{item_id, status: handed\|accrued, month, month_label, amount, accrued_at, actual_amount}` или `null` — и `payroll_available` (у списка тоже: «Начисления» включены). Узлы: `hr.orders`; `hr.incentives` (премии, поощрения, взыскания); `hr.absences` (отпуска, командировки, график) — `view/create/edit/delete` (`access/0032`). Область отдела — только свои сотрудники (чужой — 403). Оклад в приказе — только с `hr.employees.salary` (`view` видит, `edit` пишет; иначе `salary: null` и 403 на запись). Приказ о переводе или увольнении без сотрудника — 422 |
| `/api/hr/v1/{тип}/{id}`                   | GET, PATCH, DELETE | PATCH частичный (`null` у обязательного — 422). Согласуемый документ правится и удаляется только в черновике или «на доработке» — иначе 409 (`assert_editable`); зарегистрированный (любого типа, и поощрение) — 409, пока регистрация не аннулирована; переданный в бухгалтерию — 409, пока не отозван. Отправка — `approvals/<subject_type>/<id>/submit` |
| `/api/hr/v1/{bonuses\|business-trips}/{id}/payroll` | POST, DELETE | Бухгалтерия («Начисления», `apps.payroll`, этап B): POST `{month: "ГГГГ-ММ"}` — передать утверждённый документ (иначе 409; по умолчанию и зарегистрированный — иначе 409, настройка `payroll_requires_registration`) за месяц начисления, снимок — сотрудник, заголовок, номер, сумма премии или плановая стоимость командировки; уже переданный — 409. DELETE — отозвать, пока бухгалтер не отметил «начислено» (иначе 409). `edit` на узле типа; у прочих типов — 404; выключенные «Начисления» — 503. Пока позиция действует, документ не правится, не удаляется и регистрацию с него не аннулировать (409). Ответ — документ |
| `/api/hr/v1/{тип}/export.xlsx`            | GET    | Реестр типа в xlsx (учёт по запросу ФД, `services/hr_docs_export.py`): тот же отбор, что у списка, все строки по дате, колонки типа (оклад — только при `sees_salary`), рег. номер и дата регистрации, строка «Итого» с суммами (денежный формат, числа). Больше 10 000 строк — 422 «сузьте отбор». Узел типа `view` |
| `/api/hr/v1/{тип}/{id}/register`          | POST   | Регистрационный номер «12-к» (`services/registration_service.py`): порядковый в журнале с начала года + индекс журнала (`к` — приказы по личному составу, `о` — отпуска и график, `км` — командировки, `п` — премии и поощрения, `в` — взыскания; индексы настраиваются). Тело `{reg_date?, seq?}`; только утверждённый документ (поощрение — в любой момент), иначе 409; повтор — 409 с номером; дата в будущем — 422. `edit` на узле типа; номер вручную (`seq`) и прошлая дата — только с `delete` (руководитель кадровой службы), иначе 403; занятый номер — 409. Приказу номер ставится и в кадровую историю (`PersonnelHistory.order_number` — «№ 12-к от 20.11.2026»). Ответ — документ |
| `/api/hr/v1/{тип}/{id}/register/annul`    | POST   | Аннулировать регистрацию `{reason}` (от 3 символов): номер остаётся в журнале с пометкой и больше не выдаётся, документ снова правится, у приказа в кадровой истории — снова основание. `delete` на узле типа |
| `/api/hr/v1/registration-journal`         | GET    | Журнал регистрации `?journal=personnel\|leave\|trip\|incentive\|discipline&year=` (год по умолчанию — текущий): `{code, title, index, storage, year, base, last, rows: [{seq, number, reg_date, doc, object_id, url, title, employee_id, employee_name, personnel_number, manual, annulled_at, annul_reason}], gaps, gaps_count}`. `title` — снимок заголовка на день регистрации (с ФИО); `gaps` — пропущенные номера после `base` (первые 200). Нужны `view` на узле документов журнала и область «вся компания» — иначе 403; неизвестный журнал — 422 |
| `/api/hr/v1/registration-journal.xlsx`    | GET    | Тот же журнал в xlsx: срок хранения журнала (п. 12 Перечня № 279-НҚ), записи по номеру, аннулированные с причиной, пропуски. Права — как у журнала |
| `/api/hr/v1/hr-documents/settings`        | GET, PUT | Журналы регистрации: GET — `{journals: [{code, title, index, default_index, default_title, storage, node, visible}], can_edit, can_view_journals, payroll_requires_registration}` (нужен `view` хоть на одном из `hr.orders`/`hr.incentives`/`hr.absences`). PUT `{journals: {<код>: {index?, title?, start?: {year, number}}}, payroll_requires_registration?}` (`payroll_requires_registration` — бухгалтерия принимает только зарегистрированные документы, по умолчанию да; `null` — не трогать) — пустая строка возвращает умолчание, индекс другого журнала — 409, `start` — последний номер, выданный на бумаге до запуска системы (следующий будет на один больше, номера до него не пропуски). Запись — `delete` на `hr.orders` с областью «вся компания» |
| `/api/hr/v1/vacation-schedules/{id}/lines[/{line_id}]` | POST, PATCH, DELETE | Строки графика отпусков (сотрудник, с/по); отпуск должен начинаться в году графика (422); график заперт — 409. Ответ — график целиком; у строки `lines[]` с волны 3 есть `department_id` (отдел сотрудника по номеру — одноимённые отделы бывают; по нему диаграмма графика группирует строки и ищет пересечения) |
| `/api/hr/v1/employees/{id}/hr-documents`  | GET    | Кадровые документы сотрудника по типам, на узел которых у вызывающего есть `view` — раздел «Приказы и поощрения» личного дела |
| `/api/hr/v1/esutd`                        | GET    | Что внести в ЕСУТД: невнесённые заключения, допсоглашения и прекращения (в т.ч. уволенный с непрекращённым договором) по сотрудникам в области вызывающего, по сроку — `{items: [{key, kind, employee_*, contract_id, amendment_id, document, deadline, status, days, …}], can_edit}`. Сроки — `apps/hr/personnel_file/esutd.py` (5 рабочих / 15 календарных / 3 рабочих / 10 рабочих дней, производственный календарь `refdata`; `refdata` выключен — 503). Узел `hr.personnel_file` (`view`) |
| `/api/hr/v1/personnel-file/settings`      | GET, PUT | Состав дела «по решению ТОО»: `{optional_items: [коды]}` (`hr.OrgSettings` `personnel_file.optional_items`); код не из необязательных пунктов — 422. Реквизиты обложки и описи (этап 5): `nomenclature_index` (до 32 символов), `keeper_unit` (пусто — «Отдел кадров»). PUT частичный: `null` у поля — не трогать. Чтение — `view`, запись — `edit` на `hr.personnel_file` |
| `/api/hr/v1/employees/users/`             | GET, POST | User picker for "create employee from user" (`?search=`, `?limit=`); each row carries the data that can be pulled into a card plus `employee_id` ("already has a card"). POST creates the platform user via `apps.users.interface.create_user` |
| `/api/hr/v1/employees/sources/mailboxes`  | GET    | Corporate mailboxes as a prefill source (`?search=`, `?unassigned=1`). Empty list — not 503 — when `apps.mail` is disabled |
| `/api/hr/v1/employees/prefill`            | POST   | Preview a transfer: `{source: {type: user\|employee\|mailbox, id}, employee_id?}` → per-field `fill`/`conflict`/`same` diff. Writes nothing |
| `/api/hr/v1/employees/{id}/prefill/apply` | POST   | Apply the ticked fields only; a field absent from the preview is ignored. `department_id`/`position_id` additionally require the transfer permission |
| `/api/hr/v1/employees/match-suggestions`  | GET    | "This person may already exist": similar user accounts and similar employee cards, by email/phone/name |
| `/api/hr/v1/employees/import-candidates`  | GET    | User accounts that have no employee card yet |
| `/api/hr/v1/employees/bulk-import`        | POST   | Create cards in one batch; answers with `{created, skipped: [{user_id, reason}]}` — a partially successful batch is a result, not an error |
| `/api/hr/v1/departments/`                 | GET, POST | Tree (`ltree path`)         |
| `/api/hr/v1/departments/tree`             | GET    | Full tree                      |
| `/api/hr/v1/positions/`                   | GET, POST | `personnel_file_categories` — категории личного дела, которые должность добавляет всем на ней: подмножество `mol\|secret\|minors\|medical\|dispensary` (иное — 422), без повторов, в порядке каталога; в PUT `[]` снимает все, отсутствие поля — не трогает |
| `/api/hr/v1/positions/levels/`            | GET, POST | Level thresholds                |
| `/api/hr/v1/positions/{id}/substitutions` | GET, POST | Substitution matrix — GET: JWT, POST: admin=True |
| `/api/hr/v1/substitutions/{id}`          | PATCH, DELETE | Edit/delete (admin=True) |
| `/api/hr/v1/acting-assignments`          | GET, POST | Temporary position holders (BPP D-22): who acts for a position `date_from`..`date_to` (inclusive), `basis`. GET `?position_id=&employee_id=&active_on=YYYY-MM-DD` — `hr:read`; POST — `hr:admin`. 422 with a readable reason for an inactive position, a non-working employee or one without an account, dates out of order |
| `/api/hr/v1/acting-assignments/{id}`     | PATCH, DELETE | Edit (partial, dates re-checked) / delete — `hr:admin` |
| `/api/hr/v1/approvals/{subject_type}/{id}/submit` | POST | Отправить кадровый объект на согласование через `apps.signoff`. JWT, БЕЗ `admin=True` — отправляет тот, кто завёл заявку, а решает маршрут. `subject_type` — один из десяти `hr.*` (матрица HR-FRM-004, список в roadmap §6.4); 404 — неизвестный тип или нет такой строки, 409 — маршрут не настроен / объект уже на согласовании / в этапе не осталось согласующих / объект заперт. Ответ — карточка процесса с этапами |
| `/api/hr/v1/vacancies/`, `/applications/…`, `/recruitment/settings` | — | Рекрутинг — раздел «Рекрутинг» ниже |
| `/api/hr/v1/time/`                        | GET, POST | Time tracking               |
| `/api/hr/v1/documents/`                   | GET, POST | HR documents (now plain Django models, MongoDB is gone). Старый реестр: после `manage.py hr_personnel_files_import` документы лежат в личных делах, а реестр компании — только для чтения (`OrgSettings` `personnel_file.legacy_documents_readonly`): POST, PATCH/PUT и DELETE `documents/{id}/` — 409 (после проверки прав), чтение и скачивание остаются; у перенесённого — `metadata.personnel_file` `{document_id, file_id, item_code, moved_at}` |
| `/api/hr/v1/documents/state`              | GET    | Режим старого реестра для экранов «Документы» и «Архив»: `{readonly, total, moved}`. Гейт `hr:read` |
| `/api/hr/v1/department-folders/`          | GET    | Department folders visible to current user |
| `/api/hr/v1/department-file-folders/`     | GET, POST | User-created folders inside a department |
| `/api/hr/v1/department-files/`            | GET, POST | Department-scoped files; stored via `apps.media_files.interface` |
| `/api/hr/v1/department-files/{id}/`       | GET, PATCH, DELETE | Карточка файла (`mime_type`, `updated_at`, `can_share`), PATCH — только `description` (≤ 2000); DELETE — удалить файл. Права — доступ к папке отдела (свой отдел или `is_elevated`); у файла неактивного отдела — 404. Без контекста компании GET и PATCH — 403 `company_required` до запросов к `hr_*` (волна 2) |
| `/api/hr/v1/department-files/{id}/link`   | GET    | Ссылка на байты: `?mode=inline|attachment` → `{url, expires_at}`, подпись `media_files.interface.signed_url` на **5 минут**, режим «скачать» входит в подпись (`dl=1`). Пускает папку отдела и держателя `user`-доступа к файлу. Это единственный путь к байтам файла отдела: `file_url` из списка для просмотра и скачивания не используется |
| `/api/hr/v1/department-files/{id}/shares` | GET, POST | Доступы файла. POST `{kind:"user", user_ids[1…50], expires_in_days 1…90 (7)}` — доступ сотрудникам (уведомление `hr.file_shared`, повторная выдача только продлевает срок) или `{kind:"link", audience:"members"|"anyone", confirm_external, expires_in_days}` — ссылка: ответ несёт сырой `token` и **относительный** `path` (`/s/f/<token>`) один раз, ключа `url` нет — адрес собирает фронт из `window.location.origin`, в базе только SHA-256. Выдают сотрудник отдела (папка) и `is_elevated`; получатель доступа — нет (403). GET — действующие доступы (`can_revoke` у строки) |
| `/api/hr/v1/department-file-shares`       | GET    | Выдачи: ровно один из `?created_by=me` (свои — всегда) или `?department_id=<id>` (папка, глава отдела, кадровая служба в области роли), иначе 422 |
| `/api/hr/v1/department-file-shares/{id}`  | DELETE | Отзыв (204): автор, глава отдела (только действующий), кадровая служба (`hr:admin` в области роли), `is_elevated`; сотрудник отдела — 403; прочие и получатель — 404, как у несуществующего |
| `/api/hr/v1/department-files/shared-with-me` | GET | «Мне поделились»: действующие `user`-доступы текущего пользователя (файл, отдел, кто выдал, срок) |
| `/api/hr/v1/department-files/share-recipients` | GET | Поиск получателей (`?q=` от 2 букв, `?limit=`): только участники компании с правом входа (`companies.interface.login_members`) |
| `/api/hr/v1/shared-files/{token}`         | GET    | Ссылка для вошедшего (JWT): `?mode=inline|attachment` → `{file, expires_at, audience, shared_by_name, link: {url, expires_at}}`; ссылка «только сотрудникам» требует членства с входом (`user_may_enter_company`). Любой отказ — один 404, лимит открытий `HR_FILE_SHARE_OPEN_LIMIT` (60 в час) по пользователю — 429 `E-RATE-01`; заголовки `Cache-Control: no-store`, `X-Robots-Tag: noindex`, `Referrer-Policy: no-referrer` |
| `/api/hr/v1/public/files/{token}`         | GET    | Анонимная ручка ссылки «любому» (`api_view(auth=None)`): тот же ответ, но вместо `shared_by_name` — `company_name`; один 404 на все отказы, лимит — тот же, по IP (`X-Real-IP`), те же заголовки. В nginx — `api_public`, токен в пути маскируется в логе (`$tender_portal_uri`), страница `/s/f/<token>` — `location ^~ /s/f/` |
| `/api/hr/v1/audit/`                       | GET    | Read-only audit log            |
| `/api/hr/v1/org/`                         | GET    | Organisational settings        |
| `/api/hr/v1/pmo/`                         | GET, POST | Project management office   |
| `/api/hr/v1/share-links/`                 | GET, POST |                              |
| `/api/hr/v1/public/org/{token}`           | GET    | Public org-chart by share link — nginx `api_public` rate limit |
| `/api/hr/v1/holding/headcount`            | GET    | Сводка по группе: люди/структура/штат по каждой действующей компании (блок H, `holding.*` через `apps/hr/holding_models.py`). JWT + гейт `module="hr", level="read"`, ПЛЮС только поддомен компании вида «холдинг» (`apps.companies.interface.is_holding`) — платформенный админ проходит всегда; 403 с чужого поддомена, 503 пока `migrate_companies` пересобирает представления |

### Рекрутинг (22.11, `apps/hr/recruitment`)

Заявка на подбор — задача «Подбор сотрудника» (`POST /api/tasks/v1/tasks/`
с `task_type: "recruitment"` и блоком `extension` — см. «Типы задач с
хозяином» в разделе `apps.tasks`): вакансия заводится сама, поэтому ручки
создания вакансии нет. Все ручки — под гейтом `module="hr"` с явным уровнем и
узлом `hr.recruitment` (`access/0034`: junior `view`, middle/senior
`view/create/edit`, lead ещё `delete`); область «отдел» режет по отделу
вакансии (чужая — 404). До 22.11 эти ручки были открыты любому вошедшему.

| Endpoint | Method | Notes |
|---|---|---|
| `/api/hr/v1/recruitment/settings` | GET, PUT | `{department_id, department_name, onboarding_user_id, onboarding_user_name}` — отдел подбора (туда уходят заявки; не задан — заявка 409) и кто оформляет выход принятых (`null` — рекрутер заявки). PUT частичный (`null` — очистить), нужен `delete` на узле; закрытый отдел или не работающий сотрудник — 422 |
| `/api/hr/v1/vacancies/` | GET | `?status=active\|open\|on_hold\|closed\|all` (по умолчанию `active`), `?department_id=`, `?q=` (вакансия или должность). Ответ `{items, total, truncated, counts: {active, closed, all}}`, до 500 строк. Строка — `{id, title, position_id, position_title, department_id, department_name, headcount, hired, stages: {new, reviewed, interview, offer, rejected, hired}, candidates, status, status_label, close_reason (filled\|cancelled\|manual\|""), close_reason_label, desired_start, requested_by(_name), recruiter_id/_name (исполнитель задачи заявки), task: {id, key, status}\|null, opened_at, closed_at}`. POST — 405 «Вакансия открывается задачей «Подбор сотрудника»» |
| `/api/hr/v1/vacancies/{id}/` | GET, PATCH, DELETE | GET — строка + `requirements`, `description`, `applications` (кандидаты). PATCH (`edit`): `title, position_id, department_id, headcount, desired_start, requirements, description`; закрытая — 409, мест меньше принятых — 409, должность не из отдела — 422; `desired_start` становится сроком задачи заявки. DELETE — «отменить» (уровень `admin`, как до 22.11) |
| `/api/hr/v1/vacancies/{id}/{hold\|resume\|cancel\|close\|reopen\|claim}` | POST | Состояние вакансии и колонка задачи заявки: `hold` — «В ожидании», `resume`/`reopen` — «В работе» (без исполнителя — «К выполнению»), `cancel` — «Отменена» (открытые собеседования отменяются), `close` — «Готово» (укомплектована, если приняты все). Недопустимое из текущего состояния — 409. `claim` — «Взять в работу»: вызывающий — исполнитель задачи (уже взята — 409, у вакансии без задачи — 409). Ответ — карточка вакансии |
| `/api/hr/v1/vacancies/{id}/applications` | GET | Кандидаты вакансии |
| `/api/hr/v1/applications/` | GET, POST | GET `?vacancy_id=&status=active\|<этап>&q=` (ФИО, телефон, почта) → `{items, total, truncated}`. POST (`create`) — анкета `{vacancy_id, last_name, first_name, middle_name, phone, email, source (hh\|referral\|site\|social\|agency\|other\|""), cover_letter, notes, pd_consent}`: без согласия на ПДн — 422, без телефона и почты — 422, закрытая вакансия — 409. Кандидат — `{id, vacancy_id, vacancy_title, ФИО и full_name, phone, email, source(_label), status(_label), notes, cover_letter, pd_consent_at, interview_at, interview_place, interviewer_id/_name, interview_task_id, start_date, onboarding_task_id, employee_id/_name, rejection_reason, applied_at, status_changed_at}`; ответ POST и карточки — ещё `events` (журнал) |
| `/api/hr/v1/applications/archive/` | GET | Отклонённые и принятые кандидаты области (`vacancy_title` в строке) + последние 200 документов старого реестра (экран «Архив») |
| `/api/hr/v1/applications/{id}/` | GET, PATCH, DELETE | PATCH (`edit`) — анкета без вакансии и этапа. DELETE — уровень `admin` и `delete` на узле: физически, вместе с резюме и журналом; принятого — 409; открытое собеседование отменяется |
| `/api/hr/v1/applications/{id}/stage` | POST | `{status, comment, interview_at, interview_place, interviewer_id, start_date, rejection_reason}` (`apps/hr/recruitment/pipeline.py`). `interview` — время (без пояса — время платформы) и проводящий (по умолчанию автор заявки; работающий сотрудник с учёткой, иначе 422) → подзадача «Собеседование» заявки у проводящего, повтор переносит её срок; `hired` — `start_date` и свободное место (иначе 409 «Все места заняты») → подзадача «Выход сотрудника» с чек-листом, последний из N — вакансия укомплектована, заявка в «Готово»; `rejected` — причина от 3 символов, открытое собеседование отменяется; уход из `hired` отменяет выход и открывает укомплектованную вакансию. У отменённой вакансии — только отказ (409). Тот же этап (кроме собеседования и найма) — 422 |
| `/api/hr/v1/applications/{id}/employee` | POST | `{employee_id}` — связать принятого кандидата с карточкой сотрудника, заведённой обычной формой (`POST employees/`); не принятый — 409 |

Резюме — `apps.files`, владелец `hr.application`, тип `hr_resume` (PDF, DOCX,
JPG, PNG до 10 МБ, `files/0012`): папку видят держатель `view` на узле в своей
области, автор заявки и проводящий собеседование, меняет — держатель `edit`;
удаление физическое.

Source: `backend/apps/hr/urls.py` (counting both slash spellings — see
[STRUCTURE.md §4.2](STRUCTURE.md) for HR-adjacent detail and
[backend/apps/hr/services/](backend/apps/hr/services/) for the business logic).

---

## `apps.tasks` — `/api/tasks/v1`

| Endpoint                                          | Method | Notes                       |
|---------------------------------------------------|--------|-----------------------------|
| `/api/tasks/v1/tasks/`                            | GET, POST | List + create            |
| `/api/tasks/v1/tasks/export.mspdi.xml`            | GET    | Выгрузка текущего отбора таблицы `/tasks/list` в MS Project — файл MSPDI (волна 4, п.9; `services/mspdi_export.py`). Гейт `tasks:admin`. Те же фильтры и вкладка, что у `GET tasks/` (одна выборка — `_task_filters` + `_task_queryset`), но без постраничности: `offset`/`limit` не читаются. Больше 5000 задач — 422 «В отборе больше 5000 задач — сузьте отбор». Ответ — вложение `tasks-ГГГГ-ММ-ДД.xml`: ручное планирование (`Manual`, даты — как в системе, MS Project не пересчитывает их от связей), длительность — рабочие дни по календарю самого файла (базовая неделя пн–пт + исключения окна); производственный календарь читается одним вызовом `refdata.production_days` на окно дат файла; вложенность — по `parent` (родитель вне отбора — задача верхнего уровня), связи — `blocks`/`is_blocked_by` без циклов и без связей «предок — потомок»; исполнители — ресурсы и назначения. Выключенный `refdata` при датах в файле — 503; без контекста компании — 403 `company_required` до любого SQL (`company_guard.no_company_response`) |
| `/api/tasks/v1/tasks/{id}/`                       | GET, PATCH, DELETE |                  |
| `/api/tasks/v1/tasks/{id}/comments/`              | GET, POST |                           |
| `/api/tasks/v1/tasks/{id}/attachments/`           | GET, POST |                           |
| `/api/tasks/v1/tasks/{id}/activity/`              | GET    | Activity log                 |
| `/api/tasks/v1/tasks/{id}/links/`                 | GET, POST | Cross-task links          |
| `/api/tasks/v1/tasks/{id}/supervisor/`            | PATCH  | `{user_id\|null}`             |
| `/api/tasks/v1/tasks/{id}/assignees/`             | PATCH  | `[{user_id, role}]`           |
| `/api/tasks/v1/tasks/{id}/delegates/`             | POST   | `{user_id}` — supervisor only |
| `/api/tasks/v1/tasks/{id}/delegates/{user_id}/`   | DELETE |                               |
| `/api/tasks/v1/tasks/{id}/watch/`                 | POST, DELETE |                         |
| `/api/tasks/v1/tasks/{id}/progress/`              | PATCH  | `{percent}`                   |
| `/api/tasks/v1/tasks/{id}/transfer`               | POST   | «Отправить в отдел» (канбан K1.6): `{department_id, sender_department_id?}` (отправитель — только у задачи без отдела), лишние поля — 422. Глава отдела задачи или администратор задач; исполнители снимаются, статус — «К выполнению», прежний отдел остаётся связью `origin` и видит ход работ; место на досках отделов пересчитывается (старое забывается, в новом отделе — конец колонки). Отказы — `{detail, code}`: `task_transfer_forbidden`, `task_transfer_same`, `task_department_inactive`, `task_transfer_sender` |
| `/api/tasks/v1/tasks/{id}/claim`                  | POST   | «Взять в работу» (K1.6): задача своего отдела без исполнителя в «Бэклоге»/«К выполнению» → исполнитель — я, «В работе». 403 `task_claim_forbidden` (чужой отдел), 409 `task_claim_unavailable` (уже взяли). Шаг процесса, как кнопка: запреты переноса досок его не держат (решение L-02, этап S4b) |
| `/api/tasks/v1/boards`                            | GET    | Канбан-доски (этап S1, мастер-план §6.1): `{personal, departments: [{id, name, path, depth, source: own\|managed\|all, is_active}], projects: [{id, name, color, project_ref}]}` — доски, которые человек видит (отделы по поддереву и узлу `tasks.departments.all`, проекты — по правилам списка проектов) |
| `/api/tasks/v1/boards/personal`                   | GET    | Личная доска — задачи, где я участник (владелец берётся из токена, чужую не открыть). Ответ: `board {kind, id, title, color, settings {columns}}`, `columns` — по статусам в порядке `backlog…cancelled`: `{status, title, color, hidden, count, cards, has_more}` (у скрытой колонки счётчик есть, карточек нет; до 200 карточек на колонку, дальше — `?status=&offset=`), `can {admin, reorder, create}`. Карточка облегчённая: метки, срок, счётчики комментариев и вложений, участники с аватарами, `rank`, `is_new` (только на личной доске, K-28), `can_move` (вести задачу: статус и порядок), `can_edit` (полная правка: метки, участники и даты быстрой правки), счётчики чек-листа. Фильтры как в Trello: `q`, `label` (id, `none`), `member` (id, `me`, `none`), `due` (`overdue,day,week,month,none`), `completion` (`complete,incomplete`), `activity` (`1w,2w,4w,stale4w`), `new=1`, `done_days` (завершённые старше N дней не показываются, по умолчанию 30); внутри параметра — «или», между — «и»; кривое значение — 422 `board_filter_invalid` |
| `/api/tasks/v1/boards/personal/summary`           | GET    | Сводка личной доски для профиля: «новые» (до 5 и счётчик), «ближайшие» по сроку (до 5), счётчики колонок, просроченные |
| `/api/tasks/v1/boards/departments/{id}`, `boards/projects/{id}` | GET | Доска отдела (с поддеревом; связь задачи с отделом — `relation: own\|linked\|sent`) и доска проекта задач. Невидимая доска — 404. Ответ и фильтры — как у личной |
| `/api/tasks/v1/boards/personal/settings`, `boards/departments/{id}/settings`, `boards/projects/{id}/settings` | GET, PUT | Настройки доски: колонки (решение K-34) `{columns: {<status>: {title ≤ 60, color, hidden}}}`, цвет — из палитры `green…gray` или `null`; шаблоны чек-листов (этап S3) `{checklist_templates: [{id?, title ≤ 200, items: [≤ 500 символов] ≤ 50}] ≤ 20}` — у шаблона без `id` его выдаёт сервер, чужой `id` — 422 `checklist_template_unknown`, у личной доски шаблонов нет (422 `board_fields_personal`). PUT заменяет присланное целиком, `null` или отсутствие ключа — не меняет. Ответ — `{columns, checklist_templates}`. PUT — администратор доски (K-39: личная — владелец; отдел — его глава; проект — владелец проекта задач; держатель узла `tasks.boards.admin` и администратор задач), иначе 403; скрыть все колонки — 422 `board_columns_hidden` |
| `/api/tasks/v1/tasks/{id}/move`                   | POST   | Перенос карточки: `{board: {kind, id?}, status, before_id?, after_id?}` — соседи места вставки в ЦЕЛЕВОЙ колонке (без соседей — в конец). Смена колонки = смена статуса: право вести задачу и схема переходов (400 `task_transition_invalid`, в `details.allowed` — допустимые), смена пишется в журнал задачи; только порядок — администратор доски или тот, кто ведёт задачу (403). Сосед не из колонки — 409 `board_order_stale`; задачи нет на доске — 404. Ручной перенос, запрещённый правилом домашней доски задачи («Запретить перенос», K-38), — 409 `automation_blocked` с текстом правила (`details.rule_id/rule_name`), задача не меняется, запрет — в журнале запусков; так же отвечает `PATCH tasks/{id}/` со сменой статуса (сначала схема переходов — 400, потом запрет; запрет — домашних досок задачи после правки). «Взять в работу», кнопки, правила и команды запреты не держат (этап S4b). Место из запроса ставится до цепочки правил — место, поставленное правилом, сильнее. Ответ — карточка в виде доски |
| `/api/tasks/v1/tasks/{id}/seen`                   | POST   | Задачу открыли: у моей строки исполнителя снимается «новая» (K-28). 204 |
| `/api/tasks/v1/tasks/{id}/feed`                   | GET    | Лента окна карточки (этап S2, §6.4): комментарии и журнал одной хронологией, новые сверху. `?details=0\|1` (без подробностей — комментарии и ключевые события: статус, перенос, «взята в работу», отмеченный пункт, одобренный запрос доступа), `?limit=` (до 100, по умолчанию 30), `?before=<курсор>` из `next_before`. Строка: `{kind: comment\|activity, id, created_at, actor{id,name,avatar_url}\|null, body}` или `{…, field, old, new, old_label, new_label, board_field}` — у id людей и отделов подставлены имена (у событий запроса доступа `new` — «вид:id запросившего», `new_label` — его имя); строка своего поля доски (`field: "field:<id>"`, только с подробностями) несёт `board_field {id, name, type}` (у удалённого поля `name`/`type` — `null`), `old`/`new` — текст значения (у списка — название варианта на момент правки, у флажка — `"true"`), у прочих строк `board_field: null`; правка автоматизации доски (этап S4) несёт `automation {id, name}` (иначе `null`), у правила `actor: null`, у кнопки — нажавший. Невидимая задача — 404, кривой курсор — 422 `feed_cursor_invalid` |
| `/api/tasks/v1/people`                            | GET    | Люди для окна карточки и конструктора автоматизации: `?query=` (от двух букв), `?limit=` (до 50) — действующие участники текущей компании; `?ids=1,2` (до 50, вместо поиска; этап S5) — уже выбранные люди (имена в автоматизации, карточка человека при наведении на аватар), ушедших из компании и выключенных в ответе нет. Строка поиска — `{id, full_name, email, username}`; строка `?ids=` — `{id, full_name, email, username, avatar_url, position, department}`: `avatar_url` — сохранённый аватар учётки как есть или `null`, `position`/`department` — должность и отдел действующей кадровой карточки, `null` без неё, при выключенных кадрах и без контекста компании (кадры тогда не спрашиваются) |
| `/api/tasks/v1/tasks/{id}/checklists`             | GET, POST | Чек-листы задачи (K-20, §6.3): `POST {title, template?: {board_kind: department\|project, board_id, template_id}}` → 201 чек-лист; с `template` — пункты копируются из шаблона ДОМАШНЕЙ доски задачи (её отдела или проекта), иначе 422 `checklist_template_unknown`. Ответ любой ручки чек-листов — чек-лист целиком `{id, title, position, items: [{id, text, is_done, done_by{id,name}, done_at, position}], done, total}`. Права: отметить, добавить, переименовать, переставить — `require_soft_edit`; удалить чек-лист — `require_full_edit`; чужой чек-лист — 404. Лимиты — 20 чек-листов на задачу и 200 пунктов в чек-листе (422 `checklist_limit`); каждое действие, кроме перестановки, — строка журнала (`checklist_*`). Чек-листы приходят и в карточке задачи (`checklists`), счётчики — на карточке доски (`counts.checklist_done/total`) |
| `/api/tasks/v1/checklists/{id}`                   | PATCH, DELETE | `PATCH {title?, before_id?, after_id?}` — название и место среди чек-листов задачи (присланный `before_id`/`after_id`, пусть `null`, — «переставить»; сосед не из списка — 409 `checklist_order_stale`); `DELETE` — 204 |
| `/api/tasks/v1/checklists/{id}/items`             | POST   | `{text, before_id?, after_id?}` → 201 чек-лист; без соседей — в конец |
| `/api/tasks/v1/checklist-items/{id}`              | PATCH, DELETE | `PATCH {text?, is_done?, checklist_id?, before_id?, after_id?}` — текст, отметка (`done_by`/`done_at` ставятся и стираются сервером), перенос в другой чек-лист ТОЙ ЖЕ задачи (чужой — 404), место; `DELETE` → чек-лист без пункта |
| `/api/tasks/v1/boards/departments/{id}/fields`, `boards/projects/{id}/fields` | GET, POST | Свои поля доски (решение K-35, этап S3; у личной доски полей нет): `GET` → поля по порядку `[{id, board_kind, board_id, name, type: text\|number\|date\|checkbox\|list, options: [{id, name, color}], show_on_card, position}]` (право — видимость доски, 404); `POST {name ≤ 100, type, options?: [{name, color?}] ≤ 50, show_on_card?}` → 201 поле — администратор доски (403). Название уникально на доске без учёта регистра (409 `board_field_name_taken`), до 50 полей (422 `board_field_limit`), варианты — только у списка, без повторов (422 `board_field_options`), `id` варианта выдаёт сервер и не меняет при переименовании. Поля задачи — поля её ДОМАШНИХ досок: отдела `department_id` и проекта `project_id`; доска вышестоящего отдела свои поля к задачам поддерева не применяет |
| `/api/tasks/v1/boards/fields/{id}`                | PATCH, DELETE | Администратор доски поля (доска не видна — 404, не администратор — 403). `PATCH {name?, options?, show_on_card?, before_id?, after_id?}`: тип не меняется (422); `options` — список целиком (с `id` — прежние, без — новые; чужой `id` — 422), убранный вариант очищает значения у задач с журналом (`field:<id>`, актор — администратор); соседи — как у чек-листов (409 `board_field_order_stale`). `DELETE` → 204, значения поля уходят вместе с ним, журнал задач не пишется |
| `/api/tasks/v1/tasks/{id}/fields/{field_id}`      | PUT    | Значение поля задачи `{value}`: текст (≤ 500), число (числом или строкой, пробелы — разряды, запятая — дробная часть; `Decimal(18,4)`, до 14 знаков до запятой), дата `ГГГГ-ММ-ДД`, флажок `true\|false`, `id` варианта списка; `null`, пустая строка и `false` у флажка — очистить. Кривое значение — 422 `board_field_value_invalid`. Право — вести задачу (`require_soft_edit`, 403; невидимая задача — 404); поле не с домашней доски задачи — 404. Смена — строка журнала `field:<id>`. Ответ — `{home_boards}` карточки. Карточка задачи (`GET tasks/{id}`) несёт `home_boards: [{kind, id, title, fields: [поле + value], checklist_templates}]` (значение: текст, число строкой, дата ISO, `id` варианта; флажок — всегда `bool`; пусто — `null`), карточка доски — `fields`: значки полей «на карточке» с непустым значением `[{id, name, type, value, option {id, name, color}\|null}]` |
| `/api/tasks/v1/automation/catalog`                | GET    | Каталог автоматизации досок (этап S4) для конструктора: `{triggers: [{type, group, schema}], kinds: {card_button\|board_button\|due\|schedule: schema}, conditions: [{type, schema}], actions: [{type, group, schema}], board_actions, move_triggers, transitions, field_ops, param_kinds, variables, limits}` — параметры в JSON Schema; `transitions` — схема переходов, `field_ops` — что можно с полем каждого типа в триггере, условии и действиях, `param_kinds` — чем выбирать параметр по его имени, `limits` — условия, действия, люди, автоматизаций на доску (100), пределы цепочки (глубина 5, 50 действий, 10 новых задач), 200 карточек за запуск. Этап S4c добавил триггеры `priority_changed`, `subtasks_completed`, условия `in_column_for`, `idle_for`, `actor_role`, `priority`, `has_start`, `has_open_subtasks`, действия `notify_roles`, `set_priority`, `create_subtask`, `remove_checklist`, `remove_checked_items`, у `create_task` — описание, исполнители, срок через N дней, метки, чек-лист, приоритет и `unique`, у `set_due` — `next_workday`, `end_of_week`, `end_of_month` (спецификация логики §17). Триггер `card_created` — `how: created\|arrived\|any` («пришла» — перевод, смена отдела или проекта; видят правила только этой доски) |
| `/api/tasks/v1/boards/departments/{id}/automation`, `boards/projects/{id}/automation` | GET, POST | Автоматизации доски (K-36): `GET ?kind=` — по порядку, видит тот, кто видит доску (404); `POST {kind: rule\|card_button\|board_button\|due\|schedule, name, icon, trigger, conditions, actions, enabled}` → 201 — администратор доски (403). Проверка по каталогу — 422 `automation_invalid` (`details.path`; ссылки — метки, свои поля и шаблоны ЭТОЙ доски, люди компании; «Запретить перенос» — только у правила на перенос и единственным действием; действия уровня доски — у кнопки доски и расписания без колонки карточек; противоречие триггера и условий, невозможный по схеме переход по цепочке действий, «сделавший» у команд по сроку и расписанию, комментарий из одного `@card`, неизвестная `{переменная}` — тоже 422; тексты ошибок по-русски); название обязательно у всех видов; до 100 автоматизаций на доску (422 `automation_limit`), до 20 условий и 20 действий. Строка `{id, board_kind, board_id, kind, name, icon, trigger, conditions, actions, enabled, position, preset_key, next_run_at, broken_reason, activated_at, created_by, updated_by, created_at, updated_at}`; `broken_reason` — автоматизация сломана (то, на что ссылается, удалили; спецификация docs/plans/2026-10-28-kanban-automation-logic.md §10); создание — строка журнала `changed` |
| `/api/tasks/v1/boards/automation/{id}`            | PATCH, DELETE | Администратор доски автоматизации (доска не видна — 404). `PATCH {name?, icon?, trigger?, conditions?, actions?, enabled?, before_id?, after_id?}` — присланное заменяется, триггер, условия и действия проверяются вместе (прошли — поломка снята), соседи — в пределах вида автоматизации (409 `automation_order_stale`), правка — строка журнала «было → стало». Включить сломанную без правки — 422 `automation_broken`. `DELETE` → 204, журнал остаётся (строка `deleted` с названием) |
| `/api/tasks/v1/boards/automation/{id}/copy`       | POST   | Копия → 201, выключенная: две одинаковые включённые делали бы всё дважды |
| `/api/tasks/v1/boards/automation/{id}/to-template` | POST  | «Сохранить как шаблон» (волна 4, п.12; `services/automation/templates.py`, модель `AutomationTemplate`): `{name?: ≤ 200}` (лишний ключ — 422; пусто — имя правила, оба пусты — 422) → 201 — личный шаблон вызывающего. Правило должно быть на видимой доске, администратором доски быть не нужно; несуществующее правило и правило невидимой доски — один и тот же 404 `{"detail": "Automation not found"}`. Правило разбирается текущим каталогом: не разобралось — 422 `automation_template_outdated`; шаблон — копия `trigger/conditions/actions`, `kind`, `icon`, `source_rule_id` (без FK — правило могут удалить) и снимок имён `ref_names {fields: {<id>: {name, type, options: [{id, name}]}}, templates: {<id>: <title>}}` для превью. До 100 шаблонов на владельца в компании (проверка и запись — под advisory-замком) — 422 `automation_template_limit` |
| `/api/tasks/v1/automation-templates`              | GET    | Свои шаблоны, новые первыми: `[{id, name, kind, icon, trigger, conditions, actions, ref_names, source_rule_id, shared, shared_at, created_at, updated_at}]`; хеш ссылки не отдаётся никогда |
| `/api/tasks/v1/automation-templates/{id}`         | DELETE | 204; чужой или несуществующий — 404 |
| `/api/tasks/v1/automation-templates/{id}/share`   | POST, DELETE | Ссылка коллеге: `POST` → 200 `{path: "/tasks/automation/shared/<token>"}` — токен `token_urlsafe(32)`, в базе только SHA-256, сырой отдаётся один раз (адрес собирает фронт из `window.location.origin`); повторный `POST` выпускает новую — **одна действующая ссылка**, прежняя перестаёт открываться. `DELETE` → 204 (повтор — тоже 204). Чужой шаблон — 404 |
| `/api/tasks/v1/automation-templates/shared/{token}` | GET  | Шаблон по ссылке — вошедшему участнику той же компании: `{name, kind, icon, trigger, conditions, actions, ref_names, owner_name, is_own}` (шаги — как сохранены, без разбора каталогом; доска-источник не проверяется). Неизвестный, отозванный, перевыпущенный токен и токен другой компании — один и тот же 404. Токен в пути маскируется в трёх журналах (шлюз — `map` и свой `location` с журналом `tender_portal`, бэкенд — `logmask`, фронт — `maskSecretUrl` в телеметрии и в консоли общего клиента) |
| `/api/tasks/v1/automation-templates/shared/{token}/copy` | POST | «Сохранить себе» → 201: новый шаблон вызывающего с теми же `name/kind/icon/payload/ref_names`, `source_rule_id` и ссылки нет; оригинал не меняется, свой шаблон по своей ссылке копируется тоже; лимит 100 — 422 `automation_template_limit` |
| `/api/tasks/v1/automation-templates/{id}/draft`   | GET    | Черновик шаблона для доски `?board=personal\|department:<id>\|project:<id>` — ничего не пишет. Порядок проверок: компания (403 `company_required`) → шаблон свой (иначе 404 `{"detail": "Шаблон не найден"}`, ответ не зависит от `board`) → разбор `board` (422 `board_invalid`) → доска видна (404) → не личная (422 `board_automation_personal`) → администратор доски (403) → шаги разбираются текущим каталогом (422 `automation_template_outdated`) → вычистка `catalog.strip_foreign` по таблице мест ссылок `REF_PLACES`: метки, люди компании, свои поля, варианты списков и шаблоны чек-листов ЭТОЙ доски; чего нет — `null`, из списков убираются только отсутствующие id. Ответ `{kind, name, icon, trigger, conditions, actions, enabled: true, removed: [{path, ref: user\|label\|field\|option\|template, id, required}]}` — строка на каждое убранное значение **видимого** места (скрытое чистится молча); `required: true` — место надо заполнить заново (одиночное стало пустым или список опустел). Там, где пусто — законное значение («любая метка», «без шаблона»), место держит конструктор; правило рождается только обычным `POST …/automation` |
| Ручки шаблонов без контекста компании             | —      | Первой строкой — 403 `company_required` (`company_guard.no_company_response`): до разбора тела (`to-template` с кривым телом — 403, а не 422) и до поиска токена (`shared/{token}` — 403, а не 404) |
| `/api/tasks/v1/boards/departments/{id}/automation/runs`, `boards/projects/{id}/automation/runs` | GET | Журнал запусков доски — администратор доски (403): `?rule=&problems=1&before=&limit=` (до 200, по умолчанию 50), новые сверху, `next_before` — курсор. Строка `{id, rule_id, rule_name, task{id,key,summary}, event, status: ok\|no_match\|failed\|blocked\|limited\|skipped\|changed, actor_id, details, created_at}` (`details` — действия, ошибка, «было/стало», поломка `broken`; `skipped` — пропущенный запуск расписания). `problems=1` — `failed`, `blocked`, `limited`, `skipped`. Хранение — 90 дней, история настроек (`changed`) — всегда (`tasks.automation_runs_purge`; та же задача ночью сверяет ссылки — ушедшие сотрудники, удалённые отделы и проекты ломают автоматизации) |
| `/api/tasks/v1/tasks/{id}/buttons/{rule_id}`      | POST   | Кнопка на карточке: вправе вести задачу (`require_soft_edit`, 403; невидимая задача — 404), кнопка домашней доски задачи и включена (иначе 404). Действия — от нажавшего, без проверки его прав (K-39); сбой — 422 `automation_failed` с причиной, условия не сошлись — 409 `automation_not_applicable`, упор в предел цепочки — 409 `automation_limited`; текст ошибки — этого запуска. Кнопки домашних досок карточка задачи отдаёт в `home_boards[].buttons: [{id, name, icon, available, reason}]` — только тому, кто вправе вести задачу; `available` — условия кнопки сошлись на карточке сейчас |
| `/api/tasks/v1/boards/departments/{id}/buttons/{rule_id}`, `boards/projects/{id}/buttons/{rule_id}` | POST | Кнопка на доске. Без колонки — действия уровня доски (создать задачу, сортировать колонку, уведомить), нажимает тот, кто создаёт задачи на доске (403); с колонкой — над домашними карточками колонки, которые нажавший вправе вести (остальные пропускаются), у каждой своя цепочка. Ответ `{status, cards, done, skipped}` |
| `/api/tasks/v1/boards/departments/{id}/preset`, `boards/projects/{id}/preset` | POST | `{preset: "htq_process", dry_run?}` — шаблон «Процесс задач HTQ» (K-40), администратор доски: колонки, поля «Причина ожидания» и «Взята в работу», метки «Протокольные поручения» и «Просрочено», шаблон «Чек-лист», 31 автоматизация (правила, 8 запретов ручного переноса, команда «Просрочено», кнопки «Взять в работу», «На доработку», «Сдать» — каждая только в своей колонке; с этапа S4c — напоминание за рабочий день до срока, эскалация через 3 рабочих дня просрочки, «сдана — проверьте» автору и руководителю, ежедневное напоминание о задачах дольше 5 рабочих дней в «В ожидании»). Идемпотентно: повтор восстанавливает автоматизации шаблона (`preset_key`), а не дублирует. `dry_run` — тот же отчёт без записи. Ответ — отчёт `{fields, labels, templates, automations: {created, updated, unchanged}}`; поле того же названия другого типа — 422 `preset_field_conflict`. То же — `manage.py tasks_apply_board_preset --company <slug> (--department ID \| --project ID) [--dry-run]` |
| `/api/tasks/v1/boards/departments/{id}/automation/suggestions`, `boards/projects/{id}/automation/suggestions` | GET | «Рекомендации» (решение L-04, этап S4b) — личные, как в Trello: `{items: [{key, name, icon, actions, count, last_at}], can_add}` — подсказки кнопок по МОИМ ручным действиям за 30 дней на домашних задачах доски (перенос в колонку, «сам стал исполнителем», вариант или флажок своего поля, чек-лист по шаблону), от 10 повторов, не больше трёх; образец, который уже закрывает кнопка доски, и скрытые не показываются. `can_add` — администратор доски: «Добавить» = обычный `POST …/automation` с `kind: card_button` и `actions` подсказки. Видимость доски — 404 |
| `/api/tasks/v1/boards/departments/{id}/automation/suggestions/dismiss`, `boards/projects/{id}/automation/suggestions/dismiss` | POST | `{key}` → 204: «Скрыть» подсказку — для себя на этой доске |
| `/api/tasks/v1/boards/notifications`              | GET    | Доски, по которым у меня выключены уведомления (K-30): `[{board: {kind, id, title}}]`; доски, доступ к которым потерян, не отдаются |
| `/api/tasks/v1/boards/departments/{id}/notifications`, `boards/projects/{id}/notifications` | PUT | `{enabled: bool}` → `{enabled}`: выключить или включить уведомления о своих задачах доски; доска отдела действует на поддерево. Право — видимость доски (404). Ответ доски несёт `board.notifications_enabled` (`null` у личной — её не выключить). Получают уведомления только участники задачи (K-29) минус автор события (у правки автоматизации доски — и зачинщик её цепочки: человек, чьё действие её запустило, или нажавший кнопку; у команд по сроку и расписанию зачинщика нет) минус выключившие доску; адресные («вас назначили», «вам делегировали», запросы доступа и решения) доходят всегда. Заголовок уведомления — готовая фраза, код события — в ссылке `/tasks/board?card=<id>&event=<код>` (`status`, `assignee_added`, `assignee_changed`, `comment`, `transfer`, `supervisor_set`, `delegated`, `access_requested`, `access_decided`, `automation` — действие автоматизации «Уведомить сотрудников») |
| `/api/tasks/v1/tasks/{id}/access-requests`        | GET, POST | Запросы доступа (K-31): `POST {kind: execute\|own, comment?}` → 201; невидимая задача — 404, уже в этой роли — 409 `task_access_already`, у вызывающего полная правка (исполнителя и руководителя назначает сам) — 409 `task_access_unneeded`, такой же запрос ждёт — 409 `task_access_pending`. Уведомление — решающим этого вида; нет их — администраторам задач (действующие участники компании с `is_staff`/`is_superuser`). `GET`: решающим — ждущие и последние 20 решённых, остальным — только свои. Строка: `{id, task{id,key,summary}, requester, kind, comment, status: pending\|approved\|rejected\|cancelled, approve_mode, replaced, decided_by, decided_at, decision_comment, created_at}`. Карточка задачи несёт `can.request_access` (какие запросы можно отправить), `can.decide_access` и `pending_access_requests` (сколько ждущих может решить вызывающий) |
| `/api/tasks/v1/access-requests/{id}/approve`      | POST   | `{mode?: replace\|delegate, comment?}`: «владение» — `mode` обязателен (заменой — запросивший становится руководителем, прежний снимается; делегатом — строка делегата), «исполнение» — только заменой (запросивший — основной исполнитель, прежний основной снимается, соисполнители остаются); иначе 422 `task_access_mode`. Решают: «владение» — руководитель задачи и глава её отдела (держатели `Department.manager` отдела задачи и предков); «исполнение» — руководитель, делегаты, автор, исполнители и тот же глава; никого (кроме запросившего) — администратор задач. Не решающий — 403 `task_access_forbidden`; уже решён — 409 `task_access_decided` с `details.decided_by`. Решение и смена ролей — одной транзакцией под блокировкой запроса и задачи |
| `/api/tasks/v1/access-requests/{id}/reject`       | POST   | `{comment?}` — те же решающие и коды |
| `/api/tasks/v1/access-requests/{id}`              | DELETE | Отзыв своим автором, пока запрос ждёт (204); чужой — 403, решённый — 409 `task_access_decided` |
| `/api/tasks/v1/access-requests/inbox`             | GET    | Панель «Запросы» (K-32): `{to_decide: […], mine: […], to_decide_count}` — ждущие запросы к видимым задачам, где я решающий, и мои запросы за 90 дней |
| `/api/tasks/v1/boards/departments/{id}/access-history` | GET | История отдела (K-32): запросы доступа и передачи владения (смена руководителя задачи) по задачам поддерева, одной лентой, до 50 записей. `?kind=execute\|own\|transfer&status=&from=&to=` (даты `ГГГГ-ММ-ДД`, кривые — 422 `history_filter_invalid`). Строка: `{type: request, at, request}` или `{type: transfer, at, task, by, from, to}`. Право — глава этого отдела, держатель «досок всех отделов», администратор задач; иначе 404 |
| `/api/tasks/v1/labels/`                           | GET, POST |                           |
| `/api/tasks/v1/versions/`                         | GET, POST | Project versions          |
| `/api/tasks/v1/projects/`                         | GET, POST | `GET ?project_ref=<uuid>` — доска этого «Проекта» (ссылка с его карточки). Держатель узла `project.board` (ТД, ОД, ПМ, АДМ) видит, кроме досок своего отдела, доски «Проектов», которые видит в БЗО — с `project.all` все связанные, иначе проекты-участия; так же карточка доски, её `tasks/` и список `roadmaps/?project_id=`; правка доски этим не открывается. Доска задач заводится только к «Проекту» БЗО (D-02: «Проект» главный): `POST {project_ref, description?, color?, department_id?, use_production_calendar?}` — название, статус, сроки и владелец (руководитель проекта) берутся из «Проекта». Нет такого — 422; в архиве, уже с доской или со старыми перевёрнутыми сроками — 409. Название, занятое другой доской, доска получает с кодом проекта: «ЖК Нурлы Жол (П-015)». В ответе `project_ref`, `project_code`, `linked` |
| `/api/tasks/v1/projects/link-candidates`          | GET    | `?q=` — «Проекты» без доски и не в архиве (до 20), для выбора при создании доски. Гейт как у создания (`tasks:admin`) |
| `/api/tasks/v1/projects/{id}/`                    | GET, PATCH, DELETE | У связанной доски `name`/`status`/`start_date`/`end_date`/`owner_id` — копия «Проекта»: в PATCH можно прислать только те же значения, другое — 409 (правятся в «Проектах», оттуда приезжают на доску в той же транзакции). Доска без связи правится целиком |
| `/api/tasks/v1/projects/{id}/tasks/`              | GET    |                              |
| `/api/tasks/v1/roadmaps/`                         | GET, POST | Пакеты работ **на блоке**: проект → площадка → блок → **роудмап** → задача. Тело принимает `site_block_id`; площадки колонкой нет, `?site_id=` фильтрует джойном |
| `/api/tasks/v1/roadmaps/{id}/`                    | GET, PATCH, DELETE | Правка — владелец или админ. DELETE непустого пакета → 409 |
| `/api/tasks/v1/roadmaps/{id}/tasks/`              | GET    |                              |
| `/api/tasks/v1/roadmaps/{id}/metrics/`            | GET    | План (руками) против факта (свёрнут из задач): срок, люди, техника |
| `/api/tasks/v1/sites/{id}/blocks/`                | GET, POST | Блоки объекта: «Сазаган → блок 1, блок 2» |
| `/api/tasks/v1/blocks/{id}/`                      | GET, PATCH, DELETE | 409, если на блок ссылаются задачи |
| `/api/tasks/v1/blocks/{id}/volumes/`              | GET, PUT | Плановые объёмы; PUT заменяет набор целиком |
| `/api/tasks/v1/blocks/{id}/progress/`             | GET    | Выполнение **в штуках**, не в статусах задач |
| `/api/tasks/v1/tasks/{id}/volumes/`               | GET, PUT | ПЛАНОВЫЕ объёмы задачи. Факт в ответе есть, но это свёртка отчётов, а не поле |
| `/api/tasks/v1/tasks/{id}/daily-reports/`         | GET, POST | Ежедневный отчёт: сколько сделано и **когда** (`work_date` — дата ВЫПОЛНЕНИЯ, не заполнения). Единственный источник факта |
| `/api/tasks/v1/daily-reports/{id}/`               | GET, PATCH, DELETE | PATCH поднимает `current_revision` и пишет снимок; DELETE мягкий |
| `/api/tasks/v1/daily-reports/{id}/revisions/`     | GET    | Лента версий отчёта — «аналог Git» |
| `/api/tasks/v1/roadmaps/{id}/daily-reports/`      | GET    | Отчёты всего пакета; `?date_from=&date_to=` |
| `/api/tasks/v1/staff-reports/projects/`           | GET    | Проекты, по которым вызывающему разрешено вести численность. Питает селектор страницы: роут-гейт фронта шире серверного правила (в токене нет ролей вида `hr_manager`), и сузить список может только сервер |
| `/api/tasks/v1/projects/{id}/staff-board/`        | GET    | Доска численности на `?date=`: блок × (факт, план из `ResourceRequirement(kind=human)`, сверка с `Σ DailyReport.headcount`). Строка есть у каждого блока, даже пустая |
| `/api/tasks/v1/projects/{id}/daily-reports/`      | GET    | «Выработка» проекта за день или период (волна 4, п.13): `?date_from=&date_to=` (`daily-reports?date_from=2026-11-25&date_to=2026-11-30`; нет обоих — сегодня, задан один — второй равен ему), `date_from > date_to` — 422, отрезок длиннее 93 дней включительно — 422 «Период — не больше 93 дней». Права — как у численности (`_staff_project`: проект вне видимости — 404, смотреть — администратор задач, владелец проекта, держатель «Доски задач проекта»; иначе 403). Строки — ВСЕ отчёты не удалённых задач проекта за период (как столбец «ежедневка» численности, без отбора по видимости задач), `-work_date, -id`: поля `DailyReportResponse` плюс `task_summary`, `task_visible`, `site_id`, `site_name`, `site_block_id`, `site_block_name`; `task_visible` — видит ли вызывающий задачу (одним `visible_ids` на ответ), у невидимой задачи `comment: null` — текст отчёта — переписка по задаче. Без контекста компании — 403 `company_required` до разбора параметров |
| `/api/tasks/v1/projects/{id}/staff-reports/`      | GET, POST | Отчёт по ПЕРСОНАЛУ: сколько людей и каких ролей стояло на блоке. Один блок × одна дата = один отчёт (`UNIQUE` есть, в отличие от ежедневки: численность — состояние, а не сумма смен) |
| `/api/tasks/v1/staff-reports/{id}/`               | GET, PATCH, DELETE | PATCH заменяет строки целиком и пишет снимок; смена проекта/блока → 422; DELETE мягкий |
| `/api/tasks/v1/staff-reports/{id}/revisions/`     | GET    | Лента версий со снимком строк (имя роли внутри снимка) |
| `/api/tasks/v1/plan-fact/project/{id}/`           | GET    | Дерево проект → площадки → блоки → роудмапы: SPI, прогноз, отставание, S-кривая. `?date=` — отчётная дата |
| `/api/tasks/v1/plan-fact/roadmap/{id}/`           | GET    | То же + задачи пакета и его серии по дням |
| `/api/tasks/v1/equipment-usage/`                  | GET    | Что задействовано на дату D + история интервалов. Узел задаётся ровно одним из `project_id`/`site_id`/`block_id`/`roadmap_id`/`task_id` |
| `/api/tasks/v1/resource-requirements/`            | GET, POST | План количеством: «2 человека», «2 кары». `task_id` XOR `roadmap_id` |
| `/api/tasks/v1/resource-requirements/{id}/`       | PATCH, DELETE |                       |
| `/api/tasks/v1/assignments/`                      | GET, POST | Факт именами. `task_id` XOR `roadmap_id` |
| `/api/tasks/v1/assignments/{id}`                  | DELETE |                              |
| `/api/tasks/v1/task-types/`                       | GET, POST | User-extensible registry. В строке ещё `managed` (тип с хозяином), `creatable` (можно поставить из окна «Создать задачу»; `false` — ставит только хозяин, окно такой тип не предлагает) и `hint` (подсказка окна от хозяина, например куда уйдёт заявка на подбор) — см. «Типы задач с хозяином» ниже |
| `/api/tasks/v1/task-types/{id}/`                  | GET, PATCH, DELETE |                  |
| `/api/tasks/v1/equipment-categories/`             | GET, POST | Типы техники: «кара (вилопогрузчик)». Запись — админ |
| `/api/tasks/v1/work-roles/`                       | GET, POST | Роли в потребности: «монтажник» |
| `/api/tasks/v1/volume-types/`                     | GET, POST | Виды объёмов: «валы» + единица измерения |
| `/api/tasks/v1/calendar/`                         | GET, POST | Calendar events           |
| `/api/tasks/v1/calendar/{id}/`                    | PATCH, DELETE | Calendar event         |
| `/api/tasks/v1/calendar/{id}/exceptions/`         | POST   | Calendar event exception      |
| `/api/tasks/v1/calendar/timeline/`                | GET    | `{ tasks, events }` by `start`/`end` |
| `/api/tasks/v1/production-calendar/`              | GET, PATCH | Переехал в `refdata` (A7.1): nginx `rewrite` на `/api/refdata/v1/production-calendar/` на один релиз; в Django-маршрутах `tasks` нет |
| `/api/tasks/v1/sequences/`                        | GET    | Jira-style key generators     |
| `/api/tasks/v1/notifications/`                    | GET    | Колокольчик — фасад над центром уведомлений (`apps.notifications`): лента компании запроса плюс общие; `id` и `target_id` — строки, `url` — ссылка писателя |
| `/api/tasks/v1/notifications/history/`, `mark-all-read/`, `{id}/mark_read/`, `{id}/mark_unread/`, `{id}/` | GET, POST, DELETE | История и прочтение — тот же фасад; `{id}` — UUID, чужое — 404 |
| `/api/tasks/v1/contractors/`, `contractors/{id}/` | GET, POST, PATCH, DELETE | Партнёры (подрядные организации). Связь с контрагентом модуля «Закупки и оплаты» (A6.1): ввод `bpp_counterparty_id` (UUID строкой; `null`/`""` — снять), в ответе `bpp_counterparty_id` и `bpp_counterparty {id, name, reg_number, status}` (`null` при заполненном ключе — модуль выключен). Новая связь — только с «Активен» (иначе 409), неизвестный ключ — 404, контрагент у другого партнёра или расходится БИН/ИИН — 409, выключенный модуль на записи связи — 503. Смена контрагента снимает договоры привлечений (номер в `contract_no` остаётся). Прежних `counterparty_id`/`counterparty` («Договоры») в API нет |
| `/api/tasks/v1/contractors/counterparty-search`   | GET    | `?q=&limit=` (по умолчанию 20, до 100) — выбор контрагента в карточке партнёра: только «Активен», по наименованию или БИН/ИИН; строки `{id, name, short_name, reg_number, country_code, status, contact_person, phone, email, legal_address}`. Гейт — как у правки партнёра (`tasks:admin`, `admin=True`): ролей модуля закупок не требует; модуль выключен — 503 |
| `/api/tasks/v1/contractor-engagements/`, `{id}/`  | GET, POST, PATCH, DELETE | Привлечения партнёра. `agreement_id` — договор «Договоров»: принимается, только если контрагент договора перенесён (B6.1) в контрагента модуля, с которым связан партнёр (иначе 409); номер ложится в `contract_no`. `bpp_agreement_id` — договор модуля «Закупки и оплаты» (UUID): тот же контрагент, что у партнёра (`bpp_counterparty_id`), статус «Действует» или «Исполнен», основной договор (не допсоглашение); ключ не UUID, договора нет, чужой контрагент, партнёр без контрагента или неподходящий статус — 422; номер `ДГ-…` берётся у модуля (`bpp.interface.agreement_brief`) и ложится в `contract_no` (из запроса не принимается). Выбор одного договора снимает другой; смена контрагента партнёра обнуляет оба ключа, номер остаётся. В ответе — `bpp_agreement {id, number, status}`. У замороженной компании (`contracts_freeze`) новая привязка `agreement_id` — 409, старая читается |
| `/api/tasks/v1/contractor-engagements/agreement-search` | GET | `?contractor_id=&q=&limit=` (по умолчанию 20, до 100) — выбор договора модуля для привлечения: договоры контрагента партнёра в статусах «Действует»/«Исполнен» (без допсоглашений), номер / номер по документу / наименование от 2 символов. Права — как в реестре договоров (`bpp.agreements`, `bpp.agreements.all`, СН/ПМ — свои проекты): нет права — `[]`; партнёр без контрагента — `[]`. Гейт — как у правки привлечения (`tasks:admin`, `admin=True`); модуль выключен — 503. Строки `{id, number, status, name, ext_number, ext_date}` |

| `/api/tasks/v1/holding/projects`                  | GET    | Сводка по группе: проекты/объекты/задачи/отчётность по каждой действующей компании (блок H, `holding.*` через `apps/tasks/holding_models.py`). JWT + гейт `module="tasks", level="admin"` (`is_staff` без роли не проходит), ПЛЮС только поддомен компании вида «холдинг» (`apps.companies.interface.is_holding`) — платформенный админ проходит всегда; 403 с чужого поддомена, 503 пока `migrate_companies` пересобирает представления |

### Типы задач с хозяином (рекрутинг, 22.11)

Задача типа с хозяином — предмет соседней аппки (`apps/tasks/services/
type_handlers.py`; сейчас хозяин один — кадры: «Подбор сотрудника»
`recruitment`, «Собеседование» `interview`, «Выход сотрудника» `onboarding`,
системные типы `tasks/0038`). Для клиента это три правила:

- **Создание.** `POST tasks/` с типом хозяина: из окна — только `creatable`
  (иначе 422 `task_type_managed`), обязателен блок `extension` (иначе 422
  `task_extension_required`; у обычного типа блок — 422
  `task_extension_unexpected`). Блок проверяет хозяин и сам назначает отдел и
  срок задачи: у заявки на подбор — `{position_id, department_id, headcount,
  desired_start, requirements}`, задача уходит в отдел подбора, автор — глава
  своего отдела (иначе 403 `task_department_forbidden` с текстом хозяина).
  Ошибка хозяина откатывает создание.
- **Тип не меняется.** `PATCH` со сменой типа с типа с хозяином или на него —
  422 `task_type_locked`. Статус меняется как обычно, хозяин узнаёт о каждой
  смене (PATCH, перенос, «Взять в работу», перенос в отдел) и об удалении в
  той же транзакции.
- **Блок карточки.** `GET tasks/{id}/` несёт `extension` — `{type, …}` от
  хозяина по правам вызывающего (выключенный хозяин — `null`).

Соседу — `apps.tasks.interface`: `register_type_handler(slug, owner=, label=,
creatable=, hint=, prepare=, created=, status_changed=, deleted=, card=,
forbidden_message=)` из `ready()`; свои задачи — `create_linked_task(type_slug,
summary, description, parent_id, assignee_id, reporter_id, due_date,
checklist)` (подзадача берёт отдел и проект родителя), `move_task(task_id,
target, actor_id)` (по рёбрам схемы переходов, одной правкой, без запретов
доски), `update_linked_task(task_id, actor_id=, summary/description/due_date/
assignee_id)`, `claim_task(task_id, user_id)`.

Source: `backend/apps/tasks/urls.py`. FSM transitions and the role model
(reporter/supervisor/assignee/delegate/watcher) are unchanged from the
FastAPI original — see [STRUCTURE.md §4.2](STRUCTURE.md).

---

## `apps.approvals` — `/api/requests/v1` (+ SSE)

Mounted at `/api/requests/`, even though the Django app label is
`approvals` (`ApprovalsConfig.API_PREFIX = "api/requests/v1/"` —
deliberate, see `apps/approvals/urls.py`'s docstring).

**The approval engine here is `apps.signoff`, not this app.** `approvals`
designs forms and keeps the register of submitted requests; deciding them is
`signoff`'s job, exactly as it is for contracts. Consequences visible in the
API: `RequestInstance` carries `approval_state` (the `signoff.Approvable`
mixin) beside its own `status`; `POST /instances/{id}/submit/` returns a
**signoff process card** (201), not the request; `/approve/`, `/reject/`,
`/request-changes/`, `/cancel/`, `/recall/` and `/instances/batch-approve`
are **gone** — use `/api/signoff/v1/tasks/{id}/decision`, `tasks/batch-decision`
and `processes/{id}/{cancel,rework}`. Each template gets its own route in the
scope `template:<id>`, so «Отпуск» and «Закуп» are approved by different
people. `workflow_json` is no longer required when publishing a version and
is not executed; `?box=inbox|done` is answered by signoff.

| Endpoint                                                   | Method | Notes |
|-------------------------------------------------------------|--------|-------|
| `/api/requests/v1/instances/`                               | GET, POST | `?box=inbox\|sent\|cc\|done` — inbox/done come from signoff |
| `/api/requests/v1/instances/{id}/`                          | GET, PATCH | GET only for the **participants** — initiator, watcher, approver of any round, or a platform admin; anyone else gets **404** (403 would confirm the request exists). PATCH only while `approval_state` is `draft`/`rework` (the engine's lock, 409 with its reason) |
| `/api/requests/v1/instances/{id}/submit/` and `/resubmit/` | POST | Validate the form (and its `budget_line_ref`s), then start a signoff process — **returns the process card (201)** |
| `/api/requests/v1/instances/{id}/stage-values/`             | GET, PATCH | **Approver-filled fields** (see below). GET → `{keys, required_keys}`: what *this* user may fill in right now — non-empty only while a signoff stage with a `requirement_key` is active and waiting on them. PATCH `{values}` writes only those keys (foreign key or not your turn → 409 naming the reason), logs `stage_values_filled` |
| `/api/requests/v1/templates/`                                | GET, POST | Form templates |
| `/api/requests/v1/templates/{id}/`                            | GET, PATCH, DELETE |     |
| `/api/requests/v1/templates/{id}/versions/`                   | POST   | Publish a version — `schema_json` only; the route lives in signoff |
| `/api/requests/v1/templates/{id}/versions/{version_id}`        | GET    | Read a version |
| `/api/requests/v1/templates/{id}/activate/` / `/deactivate/`  | POST   |     |
| `/api/requests/v1/templates/preview`                          | POST   | Registered before `{id}` routes |
| `/api/requests/v1/projects/`                                  | GET, POST |     |
| `/api/requests/v1/projects/{id}/`                              | GET, PATCH, DELETE |     |
| `/api/requests/v1/projects/{id}/members/`                      | GET, POST |     |
| `/api/requests/v1/projects/{id}/members/{user_id}/`             | DELETE |     |
| `/api/requests/v1/reference-sources/`                          | GET, POST | Lark-Base-style lookup tables |
| `/api/requests/v1/reference-sources/{id}/`                      | GET, PATCH, DELETE |     |
| `/api/requests/v1/reference-sources/{id}/access`                | PATCH  |     |
| `/api/requests/v1/reference-sources/{id}/rows/`                 | GET, POST |     |
| `/api/requests/v1/reference-sources/{id}/rows/{row_id}`          | DELETE |     |
| `/api/requests/v1/reference-sources/my-data-tables`              | GET    |     |
| `/api/requests/v1/reference-sources/by-slug/{slug}/options`      | GET    |     |
| `/api/requests/v1/stats/mine`                                | GET | **Personal analytics — the caller's own requests only.** How many they filed (drafts counted apart, excluded from sums), for how much (`total_amount`, whose currency comes from the `contributes_to_total` money field's schema), a status and template breakdown, and **what they ordered**: line items rolled up out of every *repeatable* group — «what» is the row's first text column, «how much» the group's `summarize_keys` (or its first numeric column), «in what» its first dropdown; units are part of the grouping key, so «5 шт» and «3 кг» never add up. Read per the form **version** each request was filled on. There is deliberately **no parameter naming a user** — that is the whole access control. `?since=YYYY-MM-DD` narrows by submit date |
| `/api/requests/v1/stats/{overview,by-project,by-template,by-actor,heatmap}` | GET | **admin.** Company-wide cuts. These used to have no gate at all — the page was hidden by role in the SPA, but the endpoints answered anyone, `by-actor` included (who filed how much, across the company) |
| `/api/requests/v1/stream`                                      | GET    | SSE, see below |

### Approver-filled fields — `filled_by: "approver"`

A schema field may carry `"filled_by": "approver"`. The initiator never sees
it and `submit` does not require it, however `required` it is: it is filled
in *during* approval by the approver whose working stage is running — the
buyer's supplier and agreed amount on a purchase request, which the initiator
cannot know. `stage-values/` is the door; who may use it is decided by
signoff (`pending_requirement_keys`: pending task on an **active** stage that
has a `requirement_key`), so the CFO's stage — no requirement — cannot edit
what the buyer wrote. A stage enforces the field through the engine:
`requirement_key: "field:<key>"` makes `approve` a 409 («На этапе «…»
сначала нужно: заполнить «Поставщик» в заявке») until the field is non-blank
(`approval_hooks._check_requirement`). Reject and rework are not gated.

A numeric field may also carry `must_equal: "<key>"` or
`must_equal: "<group>.<key>"` — its value must equal that field's. The
purchase template uses it for the one check that matters: the invoice is
issued for exactly the amount that was agreed, or the «Счёт на оплату» stage
will not close (409, naming both fields and both numbers). Checked wherever
`required` is: at submit for initiator fields, at the stage for approver
fields; only when **both** values are present (empty is `required`'s
business); compared as numbers, since JSON brings amounts as both `1000` and
`"1000.00"`. A rule that could never fire — a non-numeric field, a missing
target, a field pointing at itself, or a target inside a repeatable group —
is refused when the form version is published, not when the buyer hits it.

### Widget `supplier_quotes` — the buyer's comparison sheet

The table a buyer otherwise keeps in Excel: **rows** are the lines of a
repeatable group (`items_field`), **columns** are suppliers the buyer adds,
each cell a **unit** price. The value is
`{suppliers: [{name, note, prices: []}], chosen}`; on every save the server
appends the derived `totals`, `total` and `supplier_name`
(`approvals/services/quotes.py`) — the chosen supplier's total is
Σ price × quantity (`quantity_key`, one per row when absent). The client
never sends those: money is approved against that number, so exactly one
place may compute it, and a client-sent `total` is overwritten.

`<key>.total` is then an ordinary money path (`FormSchema.paths`), so
`must_equal` and `contributes_to_total` reach it without learning about the
widget — that is how «invoice equals the chosen quote» is expressed. A stage
requiring the table (`requirement_key: "field:<key>"`) gets the table's own
answer about what is missing — one named supplier, prices for every line,
the chosen one marked — rather than a generic "fill the field".

A working stage usually wants one **block** — a non-repeatable `group`
(`repeatable: false`, value is an object) — so the panel shows exactly that
step's fields and nothing else; for a block, «filled» means its `required`
sub-fields are non-blank. `GET stage-values/` also returns `task_id`,
`stage_name`, `requires_attachment`, `requires_comment` and `file_id`, so the
panel can attach the PDF (`tasks/{id}/attachment`) and close the step
(`tasks/{id}/decision`) in one click — the engine still runs every gate.

The supplier on a purchase request is deliberately **not** a `contracts`
counterparty: a one-off purchase must not drag a registry card (BIN,
approval) behind it — a block of name (required), BIN/IIN, contact.

### Form widget `budget_line_ref` — the one door into `apps.contracts`

A template field of type `budget_line_ref` («Строка бюджета (администратор →
программа)») stores a single `budget_line_id` in `form_values_json`. The
frontend control reads `GET /api/contracts/v1/budget-lines` directly (same
list the agreement form uses, `budget_status == active` only) and renders the
«Администратор → Программа» cascade; the backend never sees the cascade, only
the id. On **submit** every filled ref is checked in one batch through
`apps.contracts.interface.get_budget_lines_brief` — unknown line, closed
budget or inactive administrator → 422 naming the field path (`rows.line` for
a widget inside a repeatable group); `ServiceDisabled` is *not* swallowed
there, so a form that carries the widget answers 503 `service_disabled` while
`contracts` is off, and a form without it never touches `contracts` at all.
The template's data table (`Управление данными`) shows the line as
«Администратор — Программа (год, валюта)», degrading to «Строка бюджета #n»
when `contracts` can't answer (`apps/approvals/services/budget_line_refs.py`).

### SSE — `GET /api/requests/v1/stream`

Served by the **ASGI** process (`backend-asgi`), not WSGI — nginx routes
this one path to the `backend_asgi` upstream with buffering off and a
3600s timeout (see the routing table above). Cross-process bridge: an
action performed against `backend-web` (WSGI) publishes to a Redis
pub/sub channel (`apps/approvals/services/dispatch.py::publish_sse`);
`backend-asgi`'s open SSE connection subscribes and forwards
(`apps/approvals/services/sse.py`). This is the one place Redis pub/sub is
still load-bearing in the new architecture (see "Internal conventions"
below).

---

## `apps.messenger` — `/api/messenger/v1` + Socket.IO

### REST

| Endpoint                                                | Method | Notes                            |
|-----------------------------------------------------------|--------|----------------------------------|
| `/api/messenger/v1/rooms/`                              | GET, POST | Create/list rooms             |
| `/api/messenger/v1/rooms/{id}`                          | GET, PATCH |                               |
| `/api/messenger/v1/messages/`                           | POST   | Send message → emits `message_new` |
| `/api/messenger/v1/messages/room/{id}`                  | GET    | Paginated history                 |
| `/api/messenger/v1/messages/room/{id}/read/{msg_id}`    | POST   | → emits `message_read`            |
| `/api/messenger/v1/messages/room/{id}/typing`           | POST   | → emits `user_typing` (frontend actually uses the Socket.IO `typing` event instead, see below) |
| `/api/messenger/v1/keys/`                               | POST   | Upload E2EE pre-key bundle       |
| `/api/messenger/v1/keys/{user_id}`                      | GET    | Fetch peer's pre-keys             |
| `/api/messenger/v1/attachments/upload`                  | POST   | Multipart upload                  |
| `/api/messenger/v1/attachments/file/{id}`               | GET    | Serve attachment                  |
| `/api/messenger/v1/attachments/file/{id}/thumb`         | GET    | Serve attachment thumbnail        |
| `/api/messenger/v1/users/ingest`                        | POST   | Replicate/upsert a user replica row |
| `/api/messenger/v1/users/me`                            | GET    | Current user's messenger identity |
| `/api/messenger/v1/users/search`                        | GET    | User picker for starting a chat  |
| `/api/messenger/v1/internal/bot-message`                | POST   | Internal/bot-only, `X-Internal-Token` header (not JWT) |
| `/api/messenger/v1/admin/rooms`                         | GET    | Admin: all rooms                 |
| `/api/messenger/v1/admin/rooms/{id}/messages`           | GET    | Admin: full history               |
| `/api/messenger/v1/admin/history/archive`               | POST   | Admin: trigger the weekly history archive job |

### Socket.IO

```
URL:  ws://<host>:3000/ws/messenger/socket.io/     (dev, via Vite)
      ws://<host>/ws/messenger/socket.io/           (prod, via nginx → backend_asgi)
Auth: { token: "<JWT>" }   (also accepted as ?token=… or Authorization: Bearer …)
```
Served by the ASGI process (`backend-asgi`) — `python-socketio`'s
`ASGIApp` wraps Django's ASGI app in `htqweb/asgi.py`; handlers live in
`apps/messenger/socket.py`. The `connect` handler itself calls
`require_service("messenger")` (`ServiceGateMiddleware` doesn't cover the
WebSocket scope, so the app checks its own gate here).

**Server → Client events:**

| Event           | Payload                                                      |
|-----------------|----------------------------------------------------------------|
| `message_new`   | `{ room_id, message: {...} }`                                |
| `message_read`  | `{ room_id, message_id, reader_user_id }`                    |
| `user_typing`   | `{ room_id, user_id, is_typing }`                             |

**Client → Server events:**

| Event       | Payload                       | ack                                         |
|-------------|--------------------------------|-----------------------------------------------|
| `join_room` | `{ room_id }`                 | `{ ok: true }` or `{ ok: false, error: "not_a_member" }` |
| `leave_room`| `{ room_id }`                 | `{ ok: true }`                                |
| `typing`    | `{ room_id, is_typing }`      | —                                              |
| `mark_read` | `{ room_id, message_id }`     | — (also persists `last_read_message_id`)      |

---

## `apps.media_files` — `/api/media/v1`

| Endpoint                            | Method | Notes                                   |
|--------------------------------------|--------|-------------------------------------------|
| `/api/media/v1/files/`              | GET, POST | GET lists (admin only); POST uploads → `FileMetadataRead` |
| `/api/media/v1/files/{id}/sign`     | POST   | Issue a signed URL for a private file |
| `/api/media/v1/files/{id}/{variant}`| GET    | Download a variant (Range, ETag support) |
| `/api/media/v1/files/{id}?sig=&exp=&dl=1` | GET | Подписанная ссылка «скачать»: `dl=1` входит в подпись (ресурс `<uuid>#dl`) — снять его, оставив подпись, нельзя; ответ `Content-Disposition: attachment`. Выдаёт `media_files.interface.signed_url(file_id, *, ttl, disposition)` (срок 60…86400 с, `disposition` — `inline`|`attachment`; нет строки или файл удалён — `None`) — для соседних аппок, у которых свои права на файл (волна 2: файлы отдела) |
| `/api/media/v1/files/{path:path}`   | GET    | Raw storage-key fallback — files with no `FileMetadata` row (avatars) |

This app is the **shared file domain** now — `hr` (department files),
`mail` (attachment seam), `messenger` (attachments), and `users`
(avatars) all store through `apps.media_files.interface`
(`store_file`/`get_file_url`/`delete_file`) instead of each keeping its own
storage client. `cms` is the one exception; it kept its own bucket and
calls `htqweb.storage` directly (it predates `media_files` as an app). See
[STRUCTURE.md §7.1](STRUCTURE.md).

---

## `apps.files` — `/api/files/v1` (ТЗ §21 «Файлы и вложения»)

Одна файловая подсистема на все объекты, к которым прикладываются документы
(`UploadFile` / `DownloadFile` из ТЗ, таблица `file_object`). Владелец —
ключ из реестра и ключ его строки — целое или UUID (документы модуля БЗО);
неподходящий владельцу ключ — 404 `E-FIL-05`, в ответах `owner_id` — строка.
Права решает владелец своими колбэками («все с правом просмотра объекта»,
ТЗ §21); типы своих файлов он заводит в справочник миграцией. Владелец может
уточнить права по типу файла (`can_view_type`/`can_modify_type`, ТЗ §21: АВР
видят не все, кто видит счёт): документов невидимого типа нет в папке и в
`types`, ссылка, новая версия и удаление такого документа — 404 `E-FIL-05`,
как у несуществующего; запрет правки типа — 403 `E-ACC-01` или 409
`E-FIL-06` (с объяснением владельца), в папке — `can_add: false` у типа.
**Новая версия — своё правило владельца** (`can_version`, необязательно): у
документа заявки «удаление — в Черновике / На доработке; далее только новая
версия» (ТЗ §21), поэтому после отправки папка закрыта (`can_modify: false`),
а новая версия приложенного документа — нет. Без `can_version` новая версия
подчиняется тем же правилам, что добавление и удаление. В папке у каждого
документа — `can_version` и `can_delete` (с учётом прав по типу), чтобы
интерфейс не предлагал отвергаемое.
**Владельцы — документы модуля БЗО**: `bpp.purchase_request` (документы
заявки, тип `request_attachment`, до 20; новая версия — автором в любом
статусе, кроме финальных) и `bpp.advance_report` (подтверждающий документ
авансового отчёта) — `apps/bpp/file_owners.py`; договор, счёт и выписка —
модули `apps/bpp/services/<подмодуль>/file_owner.py`, подключаются сами:
`bpp.agreement` (скан договора `agreement` — обязателен для отправки, 1 +
версии; приложения `agreement_annex` до 30; меняет автор в «Черновике» и «На
доработке»), `bpp.invoice` (счёт `invoice` — обязателен для «Отправить ФД»,
до 5; закрывающие `act`/`waybill`/`vat_invoice` до 10 — видят только автор,
ФД и БУХ, вкладываются по запросу БУХ и только запрошенных типов),
`bpp.bank_import` (выписка). Не приложен обязательный файл — 422 `E-FIL-04`
при отправке документа. Своих ручек файлов у документов модуля нет: всё —
через эту панель; сервисы модуля прикладывают файлы из кода
(`apps.files.interface.attach_bytes`/`replace_bytes`) тем же путём проверок и
журнала. Тесты подсистемы идут на пробных владельцах `apps/files/tests/testapp`.

У тенантного владельца компания — часть ключа файлов (`company_slug`), до
первой компании — `""`; `tenancy_bootstrap` проставляет её файлам вместе с
переездом таблиц владельца.

**Гейт:** правка справочника (`PATCH types/{code}/`) — `module="files"`,
`level="write"` (узел `files.types`); остальные ручки — в
`access/self_service.py`: папка, загрузка, версии, удаление и ссылка —
`scoped` (решает владелец), список типов — `open`.

| Endpoint | Method | Notes |
|---|---|---|
| `/api/files/v1/{owner_type}/{owner_id}/files/` | GET | Папка владельца: `storage_prefix` (`file_object/<компания или public>/<папка>/<id>/`), `can_modify` + `modify_reason`, `delete_is_physical`, `types` (справочник + правила владельца: `cardinality`, `quota_group`, `required`, `can_add`, `reason`), `quotas` (`group, max, used` — версии не в счёт), `documents` (`current` + `versions` от новой к старой, удалённые — в конце; `can_version`, `can_delete` — что можно с этим документом). Ссылок на файлы в ответе нет — только `link`. `modify_reason` — только когда менять нельзя из-за состояния владельца (подсказка автору); отказ по правам не объясняется, там `null` |
| `/api/files/v1/{owner_type}/{owner_id}/files/` | POST | `UploadFile`: multipart `file`, `file_type`; заголовок `Idempotency-Key` (повтор отдаёт первую запись; тот же ключ для другого файла/места — 422 `E-FIL-07`) → 201, версия 1 нового документа |
| `/api/files/v1/{owner_type}/{owner_id}/files/{document_id}/versions/` | POST | Новая версия: multipart `file`, `base_file_id` — действующая версия, поверх которой грузят. Уже заменена → 409 `E-CON-01` («Документ изменён пользователем … в 14:32…»). Номер версии присваивается один раз и не меняется, прежняя получает «Заменён» (`is_replaced`, `replaced_by_id`) |
| `/api/files/v1/{owner_type}/{owner_id}/files/{document_id}/` | DELETE | 204. Владелец ни разу не отправлялся — физически (строки + файл в media), повтор — 404 `E-FIL-05` (документа больше нет); иначе только `deleted_at` у всех версий, повтор — 204 |
| `/api/files/v1/{owner_type}/{owner_id}/files/{document_id}/versions/{file_id}/link` | GET | `DownloadFile`: `{url, expires_at}` — временная ссылка после проверки прав, выдаётся на каждое скачивание. Каждая выдача — событие `file_downloaded` в журнал владельца (ТЗ §25.2: кто, когда, IP, user-agent). Удалённые после отправки версии тоже отдаются — это история документа |
| `/api/files/v1/types/?owner_type=` | GET | Справочник «Типы файлов»: `code, owner_type, name, formats, max_mb, sort_order` + правила владельца |
| `/api/files/v1/types/{code}/` | PATCH | Гейт `files:write`, только `{"max_mb"}`, 1…`FILES_UPLOAD_CEILING_MB` (20) — ТЗ: «Нет / размеры / нет»; отказ гейта — общий 403 `{"detail"}` |

**Ошибки — в конверте модуля БЗО (D-28):** `{"detail", "code", "fields": [{"field", "message"}], "details"}`,
`detail` — готовый текст для человека (для формата и размера — дословно ТЗ §13.2).
Антивирус по умолчанию выключен (D-31) — `E-FIL-08`/`E-SYS-01` возможны, только
когда задан `ANTIVIRUS_CLAMD_HOST`. Коды: `E-FIL-01` 415 формат/содержимое,
`E-FIL-02` 413 размер (отдаёт и nginx), `E-FIL-03` 409 предел количества /
«1 действующий» уже есть, `E-FIL-04` 422 не приложен обязательный файл (отказ
владельца при отправке), `E-FIL-05` 404 не найдено/не видно, `E-FIL-06` 409
не тот статус владельца, `E-FIL-07` 422 некорректный запрос, `E-FIL-08` 422
антивирус нашёл угрозу (файл не сохраняется, событие `file_rejected` — только
в журнал), `E-SYS-01` 503 антивирус не ответил (файл без проверки не
принимается — повторить позже), `E-CON-01` 409 версия изменена другим,
`E-ACC-01` 403 нет прав; неподдерживаемый метод — 405 с кодом `E-FIL-07`.
Антивирус проверяет и документы вне подсистемы — сканы договорного контура
(`/api/contracts/v1/*/file`, scope `generic`) и PDF шагов согласования
(`signoff_doc`): там отказ в обычном формате, `{"detail"}` 422 (угроза) или
503 (сканер недоступен). 401, 403 несовпадения компании токена и 503 — общий формат
`api_view` (`{"detail"}`): это отказы платформы, а не подсистемы.

Байты — в media, scope `file_object` (`owner_gated`): по JWT media такие
файлы не отдаёт и не подписывает никому — только по ссылке подсистемы, так что
скачивание мимо журнала невозможно. `Content-Disposition` несёт исходное имя
(RFC 5987, кириллица сохраняется): PDF и картинки — `inline`, остальное —
`attachment`. Журнал загрузок, замен и удалений пишет те же IP и user-agent.

Журнал — `FileEvent` (django-admin «Журнал файлов», только просмотр): одна
запись на загрузку, новую версию, удаление и выдачу ссылки у любого
владельца; те же события уходят владельцу в `on_event` (его лента, если
она есть). Удаляя сам объект, владелец зовёт `files.owner_deleted`: ни разу
не отправленный уносит файлы физически, отправлявшийся оставляет их с
`deleted_at`.

---

## `apps.mail` — `/api/email/v1`

Grew considerably during the port relative to the old `email-service`
surface — this table reflects `backend/apps/mail/urls.py` as it stands now,
not the FastAPI original.

| Endpoint                                            | Method | Notes                            |
|-------------------------------------------------------|--------|-----------------------------------|
| `/api/email/v1/accounts/`                            | GET    | List mail accounts (corporate + personal) — connecting one happens via `oauth/connect/{provider}` or mailbox provisioning, not a direct POST here |
| `/api/email/v1/accounts/{id}/`                       | DELETE | Disconnect a personal account (corporate mailboxes go through `/mailboxes/{id}/archive/` instead) |
| `/api/email/v1/accounts/{id}/signature/`             | PATCH  | The employee's email signature for that address (`{signature}`, max 4000 chars). Stored per **account**, not per user — a work mailbox and a personal one should not sign the same way. The frontend inserts it into the compose editor rather than the backend appending it on send, so the sender sees what goes out under their name. `404` for an account that is not yours |
| `/api/email/v1/accounts/{id}/set-default/`           | POST   |                                    |
| `/api/email/v1/accounts/{id}/sync/`                  | POST   | Trigger an incremental sync        |
| `/api/email/v1/folder/{folder}`                      | GET    | List messages in a folder (inbox/sent/drafts/trash/outbox) |
| `/api/email/v1/unread-counts/`                       | GET    |                                    |
| `/api/email/v1/send`                                 | POST   | `folder='outbox'` + `deliver_email.delay(...)` (Celery) |
| `/api/email/v1/draft`                                | POST   | Save a draft                       |
| `/api/email/v1/{message_id}`                         | GET    |                                    |
| `/api/email/v1/{message_id}/read`                    | POST   | Mark as read                       |
| `/api/email/v1/oauth/status`                         | GET    |                                    |
| `/api/email/v1/oauth/accounts`                       | GET    |                                    |
| `/api/email/v1/oauth/connect/{provider}`             | POST   | `provider` = `google`\|`microsoft` — returns the provider's consent URL |
| `/api/email/v1/oauth/callback`                       | GET    | `auth=None` — the provider redirects the browser here directly |
| `/api/email/v1/oauth/disconnect`                     | DELETE | Disconnects all of the caller's OAuth accounts |
| `/api/email/v1/mailboxes/`                           | GET, POST | Corporate mailbox provisioning (admin). POST first **reconciles the address** — if that mailbox already exists (locally or on the mail server) and there is a `user_id` to give it to, it is **attached** instead of duplicated, and the response carries `attached: true` + `detail`. Otherwise it really creates the mailbox on the mail server; `502` + `{detail, mailbox}` when the server refuses (the local row survives, flagged `status=error`), If the found mailbox is attached but the platform could not obtain credentials for it (plain IMAP, or Mailcow refusing an app-password), the response carries `awaiting_password: true` — the mailbox is linked and visible, and the **employee** enters the password from their profile, the Mail section, or the post-login banner. Send `attach_if_exists: false` to force a brand-new address |
| `/api/email/v1/mailboxes/lookup/`                    | GET    | The same reconciliation as a preflight, so the create form can say what the button will do. Query: `address=`, or the create-form fields `local_part=`/`email=`/`first_name=`/`last_name=`, plus optional `user_id=`. A **corporate** `email=` wins over the transliterated name — `ruslan.amirov@htq.group` names the address outright, so guessing `r.amirov` from the full name would both misname the mailbox and look up the wrong one. Returns `exists`, `source` (`none`\|`local`\|`remote`\|`both`), `checked_remote`, `owner_user_id`, `owner_conflict`, `can_attach`, `needs_password`, `detail`. `checked_remote: false` means the server could not be asked (plain IMAP has no such command, Mailcow unreachable, no server configured) — deliberately **not** the same as "no such mailbox" |
| `/api/email/v1/mailboxes/status/`                    | GET    | What the connected mail server can do — `provisioner` (`mailcow`\|`imap`\|`none`), `domain`, `can_create_remotely`, `can_list_remote`, `allow_self_service`. The admin UI reads it to avoid promising what the server can't do |
| `/api/email/v1/mailboxes/settings/`                  | GET, PUT | Mail-server credentials, editable from the UI. Response splits `value` (stored in the DB; empty = inherit) from `effective` (what actually applies), plus `overridden` listing which fields the DB wins. The Mailcow API key is write-only — `mailcow_api_key_set` is the only thing read back; `""` means "leave unchanged", `null` clears the override |
| `/api/email/v1/mailboxes/settings/test/`             | POST   | Runs the same check chain as `manage.py mail_check` and returns it as `{ok, steps[]}` — each step carries `status` (`ok`\|`fail`\|`skip`), `detail`, an actionable `hint`, and `data` (e.g. the server's real folder list). Passwords are never echoed back |
| `/api/email/v1/accounts/connect-imap/`               | GET, POST | **Non-admin.** Connect any mailbox over IMAP/SMTP — the third way to add mail, next to OAuth and the corporate mailbox. GET (`?address=`) returns suggested server settings (known providers verbatim, otherwise `imap.<domain>` flagged `guessed`); POST verifies the credentials with a live IMAP login **before** writing anything. No domain restriction — this is the user's own mailbox, not a platform resource |
| `/api/email/v1/accounts/{id}/imap-password/`         | POST   | **Non-admin.** Update the stored password after changing it on the server; the new one is verified by logging in, so sync cannot silently stall |
| `/api/email/v1/accounts/connect-corporate/`          | GET, POST, DELETE | **Non-admin.** An employee supplies the password for their corporate mailbox (`{address, password}` verified by a live login before anything is written). GET reports `allowed`, `self_service`, `domain`, `own_address` (the employee's own corporate address, resolved server-side so the form need not be trusted), the current mailbox and `awaiting_password`; DELETE detaches it from the platform without touching the mail server. Normally requires `allow_self_service` — **except** two cases that carry no impersonation risk: the mailbox is already assigned to that employee and `awaiting_password` is true (refusing would mean "the mailbox is yours but you may not use it"), or the address equals their own platform email (an address the admin assigned them). The password is still mandatory and still verified by a live login in both — knowing an address proves nothing, since colleagues' addresses are on every email they ever sent. The address domain must match the corporate one, and a mailbox already owned by someone else is a `409` |
| `/api/email/v1/mailboxes/reconcile/`                 | GET, POST | Two-way platform ↔ mail-server reconciliation. GET = report only. POST body `{apply, direction}`, `direction` = `report`\|`pull`\|`push`\|`both`. Also links ownerless mailboxes whose address equals a user's email (`kind="unlinked"` → `action="linked"`, plus an `EmailAccount` for that user) |
| `/api/email/v1/mailboxes/{id}/`                      | GET, PATCH | Every mailbox payload also carries `awaiting_password` — linked to a user, no stored credentials, and a mail server that would need them |
| `/api/email/v1/mailboxes/{id}/reset-password/`       | POST   | `502` when the mail server rejects the change — the stored password is left untouched |
| `/api/email/v1/mailboxes/{id}/archive/` / `/restore/`| POST   | Also disables/enables the mailbox on the server |
| `/api/email/v1/mailboxes/{id}/forwarding/`           | POST   | Mailcow only                       |
| `/api/email/v1/mailboxes/aliases/`                   | GET, POST | Mailcow only                    |
| `/api/email/v1/mailboxes/aliases/{id}/`              | DELETE | Mailcow only                       |
| `/api/email/v1/webhooks/gmail`                       | POST   | Public, no rate limit — Gmail Pub/Sub, Bearer JWT verified in-app |
| `/api/email/v1/webhooks/microsoft`                   | POST   | Public, no rate limit — Graph subscriptions (`validationToken` echo) |
| `/api/email/v1/webhooks/mailcow`                     | POST   | Public, no rate limit |

**Attachments are metadata-only** — `EmailAttachment` rows exist, but no
route on this list accepts attachment bytes (true of the FastAPI original
too, not a migration regression). `apps/mail/services/attachment_service.py`
has a `store_attachment` seam ready (via `apps.media_files.interface`,
scope `generic`) for whenever that's wired up.

Sync engine (`apps/mail/services/sync/`), send strategy
(`apps/mail/services/sender/`), OAuth-token encryption
(`apps/mail/services/crypto.py`, AES-256-GCM) and the mailbox-archive/purge
Celery beat job (`final_purge_archived_mailboxes`, cron 03:15) are ported
from `services/email` — see [STRUCTURE.md §4.1](STRUCTURE.md) for the deep
dive.

### Corporate mail server

**Where the settings live.** `apps/mail/services/mail_config.py` is the single
resolver every consumer reads: it merges the `MailServerConfig` row (edited in
the UI, `/admin/mailboxes` → «Подключение») **over** the env defaults, with one
rule — *an empty field in the DB means "take it from env"*. So an environment
that never touched the UI behaves exactly as before, env stays valid for the
initial rollout, and clearing a field in the form reverts it. Booleans in the
DB are nullable precisely so `imap_ssl=false` can override `IMAP_SSL=true`
(a plain boolean could not tell "off" from "unset"). Only the DB read is
cached (5s); the merge runs per call, so `override_settings` keeps working.

Which server the platform talks to is a runtime setting, not a code branch —
`MAIL_PROVISIONER` (`auto`\|`mailcow`\|`imap`\|`none`), resolved by
`apps/mail/services/provisioning/factory.py`:

* **`mailcow`** — Mailcow REST API (`MAILCOW_API_URL` + `MAILCOW_API_KEY`).
  Creates, edits, disables and deletes mailboxes for real, and can list every
  mailbox of the domain, so reconciliation sees both sides.
* **`imap`** — a plain IMAP/SMTP server with no admin API (`IMAP_HOST`).
  IMAP has no "create mailbox" command, so creating from the site means
  *verify the credentials with a live IMAP login and link the existing
  mailbox*; reconciliation falls back to probing each known row
  (`mode: "probe"` in the report — server-only mailboxes are undetectable
  there by construction, and the report says so).
* **`none`** (default when nothing is configured) — local row only, exactly
  the pre-existing behaviour.

Messages sync both ways for corporate accounts
(`apps/mail/services/sync/imap_sync.py`): new mail is pulled per folder using
a `UIDVALIDITY`-checked UID cursor kept in `EmailAccount.sync_state`, and
messages read in the platform are pushed back as `\Seen`
(`MAIL_SYNC_PUSH_FLAGS`). The driver runs from `incremental_sync_account`,
enqueued every 60s by `imap_poll_fallback` — for a non-Mailcow server that
poll is the only source of new mail, since there are no webhooks.

When the mail server is only reachable over SSH, the `mail-tunnel` compose
profile (`infra/mail-tunnel/`) forwards IMAP and SMTP; point `IMAP_HOST`/
`SMTP_HOST` at it. Setup is in `.env.example`.

---

## `apps.cms` — `/api/cms/v1`

| Endpoint                                       | Method | Notes                              |
|---------------------------------------------------|--------|----------------------------------|
| `/api/cms/v1/news/`                              | GET, POST | Public list + admin create     |
| `/api/cms/v1/news/{id}`                          | GET, PATCH, DELETE |                          |
| `/api/cms/v1/news/by-slug/{slug}`                | GET    |                                    |
| `/api/cms/v1/categories/`                        | GET, POST |                                 |
| `/api/cms/v1/categories/{id}`                    | PATCH, DELETE | admin only, no single-item GET |
| `/api/cms/v1/tags/`                              | GET, POST |                                 |
| `/api/cms/v1/tags/{id}`                          | PATCH, DELETE | admin only, no single-item GET |
| `/api/cms/v1/contact-requests/`                  | POST   | **Public**, rate-limited          |
| `/api/cms/v1/contact-requests/`                  | GET    | Admin queue                       |
| `/api/cms/v1/contact-requests/stats`             | GET    | `{ total, unread, ... }`          |
| `/api/cms/v1/contact-requests/{id}`              | GET, PATCH, DELETE |                          |
| `/api/cms/v1/contact-requests/{id}/reply`        | POST   |                                    |
| `/api/cms/v1/conference/config`                  | GET    | Static SFU/ICE config (no DB) — `apps.cms.services.conference_service` |
| `/api/cms/v1/conference/invites`                     | GET, POST | Invite links for a room. GET `?room_id=`, POST `{room_id, title, allow_guests, ttl_hours, max_uses}` → `{url, …}` |
| `/api/cms/v1/conference/invites/{id}`                 | DELETE | Revoke an invite |
| `/api/cms/v1/conference/invites/{id}/send`            | POST | Send the link: `{emails[], user_ids[]}` → email + messenger notification, per-channel best effort |
| `/api/cms/v1/conference/join/{token}`                 | GET | **Public.** What the meeting is; `room_id` only for an authenticated employee |
| `/api/cms/v1/conference/join/{token}/guest`           | POST | **Public.** `{display_name}` → guest JWT (`token_type=guest`, bound to one `room_id`) + conference runtime config |

`conference/config` отдаёт: `sfu_signaling_url` (пустой = фронт берёт
`ws(s)://<origin>/ws/sfu/`), `sfu_signaling_path`, `ice_servers`, `enabled`
(флаг сервиса `conference` в реестре) и пару полей QUIC-сигналинга —
`wt_signaling_url` (адрес моста `webtransport`, пустой = мост не
анонсирован, работаем по WebSocket) и `wt_certificate_hashes` (DER SHA-256
самоподписанного сертификата моста для dev; с сертификатом от настоящего CA
список пуст).

## Conference history — `/api/conference/v1/*`

Аппка `apps.conference`: кто собрал встречу, когда, кто был, запись и
протокол. Не путать с `/api/cms/v1/conference/*` выше — там рантайм-конфиг
SFU и ссылки-приглашения; здесь то, что от встречи ОСТАЛОСЬ.

**Доступ:** участники встречи + `is_staff`/`is_superuser`. Чужому сотруднику
отвечаем **404, а не 403** — иначе перебором id можно узнать, что встреча
была, кто её собирал и как называлась. Гостевой JWT отбивается на уровне
`api_view` (`token_type="guest"` ≠ `access`).

| Endpoint | Method | Notes |
|---|---|---|
| `/api/conference/v1/sessions/` | GET | История: `?page=&limit=&q=&from=&to=&mine=1`. Конверт `{items,total,page,pages,limit,recorded_total,active_total}` — семь ключей намеренно, см. ниже |
| `/api/conference/v1/sessions/{id}` | GET | Карточка: участники, состояния, **подписанные** `recording_url`/`download_url`/`poster_url` |
| `/api/conference/v1/sessions/{id}/transcript` | GET | `?format=json` (по умолчанию) `\|txt\|md`; txt/md отдаются вложением |
| `/api/conference/v1/sessions/{id}/events` | GET | Журнал: вход/выход, камера, чат |
| `/api/conference/v1/sessions/{id}/recording` | GET | **302** на временную ссылку хранилища; `?download=1` — как вложение |
| `/api/conference/v1/sessions/{id}/poster` | GET | 302 на кадр-заставку |
| `/api/conference/v1/internal/sessions` | POST | **Только для SFU.** `{room_id, created_by_id, created_by_name}` → `{session_id, recording_enabled, …}` |
| `/api/conference/v1/internal/sessions/{id}/participants` | POST | `{peer_id, display_name, user_id, is_guest, action: join\|leave}` |
| `/api/conference/v1/internal/sessions/{id}/events` | POST | `{kind, peer_id, at_ms, payload}` |
| `/api/conference/v1/internal/sessions/{id}/artifacts` | POST | Сырые дорожки на общем томе |
| `/api/conference/v1/internal/sessions/{id}/finish` | POST | Комната опустела; ставит сборку в очередь |

**`recording` и `poster` объявлены `auth=None`, и это не дыра.** Тег
`<video src>` не отправляет заголовок `Authorization` — по обычному JWT плеер
до записи просто не достучался бы. Поэтому карточка встречи (там JWT есть и
права проверены) выдаёт ссылку с подписью `?sig=&exp=`, а эндпоинт проверяет
подпись вместо токена; обычный API-клиент по-прежнему может прийти с
`Bearer`. Схема подписи — общая с `htqweb/storage/signed_url.py`, привязана к
конкретной встрече: подпись от одной записи не откроет другую. Отдаётся
именно **302 на presigned-адрес**, а не байты через Django, — только так у
плеера остаётся `Range`, то есть перемотка.

**Внутренний канал закрыт общим секретом** `CONFERENCE_INTERNAL_TOKEN`
(заголовок `X-HTQ-Internal-Token`), а не JWT: у SFU нет пользователя, от чьего
имени ходить. Пустой секрет **закрывает** приём, а не открывает всем. Все
пять ручек идемпотентны — сеть между контейнерами теряет ответы, и повтор не
должен ни раздваивать встречу, ни запускать вторую сборку видео.

**Про семь ключей в конверте списка.** `unwrapPaginatedEnvelope`
(`frontend/src/api/client.ts`) разворачивает ответ в голый массив ровно
тогда, когда ключей пять — `{items,total,page,pages,limit}`. Лишние
`recorded_total`/`active_total` и оставляют конверт целым, так что пагинация
на странице истории работает (тот же приём, что у истории уведомлений с её
`unread_total`).

**Ретенция.** `expires_at = started_at + CONFERENCE_RETENTION_DAYS` (25 дней).
Celery-beat раз в сутки стирает медиа из хранилища и переводит встречу в
`recording_state="purged"`; строка истории, участники, события и текстовый
протокол сохраняются навсегда. Запрос записи у вычищенной встречи — 404 с
человеческим объяснением, а не пустой ответ.

---

## `apps.contracts` — `/api/contracts/v1`

Budgets, the counterparty registry, and agreements.

**Permissions are no longer a flat "read = JWT, write = admin".** Since
`apps.signoff` was wired in, approval — not the admin flag — is the control
on the three approvable models:

| Operation | Auth |
|-----------|------|
| All reads | any valid JWT |
| **Create** a budget / counterparty / agreement (incl. the `/full` variants) | any valid JWT |
| **Submit** one for approval (`/submit`) | any valid JWT |
| **Attach a scan** (`agreements/{id}/file`) | author while the agreement is `draft`, or admin always — checked on the row, not by decorator |
| Everything else — PATCH, DELETE, `/status`, and the whole reference layer (countries, programs, administrators) | admin |

The rationale: if only an admin can create a budget line, a three-stage
approval route over budget lines has nothing to approve. Attaching the scan
is bundled with creation because an agreement without its document isn't
worth submitting; replacing it after submission stays admin-only, since
`attach_file` **replaces** the reference and swapping the scan mid-approval
would mean approvers signed off on a document that is no longer in the card.

Every path is registered in **both** the slashed and bare spelling
(`APPEND_SLASH = False`). No frontend consumes this yet.

**Заморозка после переноса в БЗО (A6.2, D-S6-4).** Признак — строка
`contracts.FreezeState` в схеме компании; ставит и снимает её только
`manage.py contracts_freeze --company <slug> [--comment …] [--actor <user_id>] [--undo]`
— шаг ранбука после проверок `bpp_migrate_contracts` (морозит человек, когда ФД
сверил сальдо). Повтор идемпотентен (дата первой заморозки не сдвигается),
`--undo` возвращает запись. У замороженной компании:

- любой метод, кроме `GET`/`HEAD`/`OPTIONS`, под `/api/contracts/` — **403**
  `{"detail": "Раздел перенесён в «Закупки и оплаты». Данные доступны только для чтения.", "code": "contracts_frozen"}`
  — до аутентификации и вьюхи, всем, включая суперпользователя
  (`apps/contracts/middleware.py`, после `CompanyContextMiddleware` и
  `ServiceGateMiddleware`; без компании запроса признак не спрашивается);
- django-admin раздела — только чтение;
- чтение (списки, карточки, файлы) работает как раньше; `ServiceStatus`
  домена не трогается — архив обязан читаться;
- соседние компании пишут как раньше.

`GET /api/contracts/v1/freeze` → `{frozen, frozen_at, comment}` (права — как у
остального чтения раздела: любой JWT; вне контекста компании — `frozen: false`).
Карточки `GET agreements/{id}`, `invoices/{id}`, `counterparties/{id}` несут
`migrated_to: [{target_type, target_id, number}]` — куда запись переехала в
модуль (`bpp.interface.migrated_targets`, только документ того же рода:
`bpp.agreement` / `bpp.invoice` / `bpp.counterparty`; техническая заявка
переноса не показывается); в списках — `[]`, при выключенном `bpp` — `[]`.
Согласования (`/api/signoff/`, мимо префикса раздела): в замороженной компании
запуск согласования документа `contracts.*` и возврат закрытого документа на
доработку — тоже 403 `contracts_frozen` (колбэки предметов, `approval_hooks._guard`).
`contracts_freeze` не морозит раздел, пока есть идущие согласования его документов
(ошибка со списком); `--revoke-pending` отзывает их (документы — в черновик) и
замораживает одной транзакцией; документы «на согласовании» без процесса (отзывать нечем) замораживаются как есть и печатаются в отчёте команды. Пока в схеме компании нет таблицы заморозки
(код выкачен, `migrate_companies` не прогнан) раздел считается незамороженным
(`fallback contracts.freeze.table_missing`, expected). Фоновых задач у `contracts` нет.

**Purchase requests → documents.** `Agreement` and `Invoice` carry an optional
`request_id` — the approved request of the form builder («Запросы») they
fulfil, a plain integer (no cross-app FK). It is accepted on create and PATCH
and enforced by `services/request_link.py`: the request must exist, be
`approved`, carry a `budget_line_ref` value, and that value must equal the
document's `budget_line_id` — otherwise 409 naming the request and the reason.
Moving a linked document to another budget line is refused the same way. A
successful link writes a `document_linked` event into the request's activity
feed through `apps.approvals.interface.log_linked_document`. Documents without
`request_id` never touch `approvals`; documents *with* one answer 503 while it
is disabled. `?request_id=` filters `GET /agreements` and `GET /invoices`.

| Endpoint                                          | Method | Notes                          |
|---------------------------------------------------|--------|--------------------------------|
| `/api/contracts/v1/freeze`                       | GET    | `{frozen, frozen_at, comment}` — раздел заморожен после переноса в БЗО (A6.2); запись тогда — 403 `contracts_frozen` |
| `/api/contracts/v1/enums`                        | GET    | Choice labels + `committing_statuses` + status-transition table, so the frontend doesn't keep its own copy |
| `/api/contracts/v1/countries`                    | GET, POST | Reference                   |
| `/api/contracts/v1/countries/{id}`               | GET, PATCH, DELETE |                    |
| `/api/contracts/v1/programs`                     | GET, POST | «Программа» + «Статья расходов» in one row. Reads carry `display_name` (`"<code> <name>"`, name alone when the optional code is empty) — the same string budget/agreement cards return as `program_name`; `?is_active=` |
| `/api/contracts/v1/programs/{id}`                | GET, PATCH, DELETE |                    |
| `/api/contracts/v1/administrators`               | GET, POST | «Администратор бюджета» — a **project in a country** (no person's name, holds no money). Reads carry `country_name` + `display_name` (`"<project> <country>"`); `?is_active=&country_id=` |
| `/api/contracts/v1/administrators/{id}`          | GET, PATCH, DELETE |                    |
| `/api/contracts/v1/budgets`                      | GET, POST | Budget lines; `?administrator_id=&program_id=&period_year=&status=&approval_state=` |
| `/api/contracts/v1/budgets/full`                 | POST   | Budget + its reference rows in one transaction (the "заявка на бюджет" form) |
| `/api/contracts/v1/budgets/{id}`                 | GET, PATCH, DELETE | Response carries computed `committed`/`remaining` — no such columns exist |
| `/api/contracts/v1/budgets/{id}/agreements`      | GET    | What the budget's remaining is made of |
| `/api/contracts/v1/budgets/{id}/submit`          | POST   | **→ approval.** Returns a signoff process card (201), not the budget |
| `/api/contracts/v1/counterparties`               | GET, POST | «Реестр контрактов»; `vat` is a **boolean** (payer / not — no rate, no certificate number), reads also carry `vat_label` (`"с НДС"`/`"без НДС"`); `?search=` matches name **or** БИН/ИИН; `?approval_state=` |
| `/api/contracts/v1/counterparties/full`          | POST   | Counterparty + country in one transaction |
| `/api/contracts/v1/counterparties/{id}`          | GET, PATCH, DELETE |                    |
| `/api/contracts/v1/counterparties/{id}/submit`   | POST   | **→ approval.** Returns a signoff process card (201) |
| `/api/contracts/v1/agreements`                   | GET, POST | `?budget_id=&counterparty_id=&administrator_id=&program_id=&period_year=&status=` |
| `/api/contracts/v1/agreements/{id}`              | GET, PATCH, DELETE | PATCH ignores `status`; DELETE only for drafts |
| `/api/contracts/v1/agreements/{id}/submit`       | POST   | **→ approval.** Draft only; re-checks currency, references and the budget limit *before* starting, because `on_review` already commits budget |
| `/api/contracts/v1/agreements/{id}/status`       | POST   | Manual status change — validates the transition. Approval drives the same machine automatically |
| `/api/contracts/v1/agreements/{id}/file`         | POST   | multipart, field `file` → stored via `apps.media_files.interface.store_file` |
| `/api/contracts/v1/agreements/{id}/file-url`     | GET    | Signed URL for the stored scan |
| `/api/contracts/v1/requests`                     | GET    | Approved requests of the form builder (`apps.approvals`) that carry a budget line — the picker for «по какой заявке». Proxy over `apps.approvals.interface.list_approved_requests`; 503 while `approvals` is off |
| `/api/contracts/v1/requests/{id}`                | GET    | Request brief (`code`, `title`, `status`, `budget_line_id`, …) via `get_request_brief` |
| `/api/contracts/v1/requests/{id}/documents`      | GET    | `{agreements, invoices}` created for that request — the «Документы по заявке» block on the request page |
| `/api/contracts/v1/advance-payments`             | GET, POST | Предоплата по договору; создание разрешено только когда `agreement.approval_state=approved` |
| `/api/contracts/v1/advance-payments/{id}`        | GET    | Карточка предоплаты |
| `/api/contracts/v1/advance-payments/{id}/submit` | POST   | **→ approval.** Возвращает карточку процесса (201) |
| `/api/contracts/v1/advance-payments/{id}/payment-order` | POST multipart | После одобрения предоплаты: «Файл платёжного поручения» + `posting_number`; нужен permission `contracts.advance_payment.record_payment` (или admin) |
| `/api/contracts/v1/advance-payments/{id}/payment-order-url` | GET | Signed URL платёжного поручения |
| `/api/contracts/v1/contract-payments` | GET, POST multipart | Оплата по договору: `administrator_id`, `agreement_id`, `amount`, файл `invoice`; администратор обязан совпадать с администратором бюджета договора |
| `/api/contracts/v1/contract-payments/{id}` | GET | Карточка оплаты |
| `/api/contracts/v1/contract-payments/{id}/submit` | POST | **→ approval.** После одобрения документ ожидает бухгалтерию |
| `/api/contracts/v1/contract-payments/{id}/invoice-url` | GET | Signed URL приложенного счёта |
| `/api/contracts/v1/contract-payments/{id}/payment-order` | POST multipart | После одобрения: `posting_number` + файл `file`; нужен permission `contracts.contract_payment.record_payment` (или admin) |
| `/api/contracts/v1/contract-payments/{id}/payment-order-url` | GET | Signed URL платёжного поручения |

### Approval fields and the two axes

All three approvable models now return **`approval_state`** (`draft` /
`pending` / `approved` / `rejected` / `rework`) alongside their existing
`status`. These are **different axes and both stay**: `status` is the
record's own lifecycle (budget closed, counterparty blocked, agreement
terminated), `approval_state` is where it sits in a signoff route. An
agreement can be `approved` by route and `terminated` in substance.

**`approval_state` also decides whether the row can be edited at all.**
Editable: `draft` and `rework`. Locked (409 on any PATCH/DELETE, and on the
child `budget-lines` of a locked budget): `pending`, `approved`, `rejected`
— a document under approval must not change under the approvers, and one
that has been decided must stay the document that was decided. The only key
is **«вернуть на доработку»** — the `rework` decision while the round runs,
or `POST /api/signoff/v1/processes/{id}/rework` once it has closed. A
decided object also cannot be re-submitted (`/submit` → 409); return it for
rework first. If `signoff` is switched off, the lock lifts entirely.

`Agreement` is the only one where approval has a domain consequence — it
drives the existing `status` machine through `ALLOWED_TRANSITIONS`:

```
submit   → draft      → on_review     (and on_review already commits budget)
approve  → on_review  → approved
reject   → on_review  → draft         (status only; the row stays locked)
rework   → on_review  → draft         (locked → editable, resubmit as a new round)
reopen   → approved   → draft         (same, from an already-approved agreement)
cancel   → on_review  → draft
```

### The gate: unapproved things can't be spent or contracted

`agreement_service._validate_context` refuses an unapproved `Budget` as a
funding source and an unapproved `Counterparty` as a party — **but only when
an active route exists for that subject type** (`signoff.has_active_route`).
With no route configured nothing is blocked, because every pre-existing row
is `draft` and an unconditional check would have bricked the module on day
one. Configuring a budget route is therefore a consequential act: from that
moment unapproved budget lines stop being spendable.

The gate fires on create and when the reference is re-pointed, never on an
ordinary edit — otherwise revoking a budget's approval after the fact would
lock you out of fixing a typo in a long-signed agreement.

If `signoff` is disabled (`manage.py service signoff --off`) the gate lifts
rather than failing: contracts keeps working, and only `/submit` returns
503. A disabled approval module should stop *requiring* approval, not stop
the contract registry.

**409 Conflict** is used throughout for "well-formed request, impossible
given the data": duplicate budget line / agreement number / БИН, an amount
that exceeds the budget's remaining, a currency mismatch with the budget
line, a disallowed status transition, a `PROTECT`ed reference still in use,
and — since the signoff wiring — no route configured, the object already
under approval, or an unapproved budget/counterparty. It is deliberately
distinct from the `422` `api_view` returns for schema violations — the
frontend needs to show the message rather than "check your fields".

---

## `apps.signoff` — `/api/signoff/v1`

Generic multi-stage approval. **Do not confuse with `apps.approvals`
(`/api/requests/v1`)** — that one is a form *designer*: it approves
`RequestInstance` rows holding JSON field values it owns. `signoff` approves
rows that already exist in **another app's own table**, addressed by a
`(subject_type, subject_id)` pair — `"contracts.budget"` + a pk. **`subject_id`
is a string everywhere in the JSON** (responses, inbox, process cards) since
26.09.2026: BPP documents are keyed by UUID. Requests still accept a number
(`"subject_id": 5` and `"5"` address the same process); integer-keyed domains
still get an `int` in their callbacks. For the BPP module `signoff.interface` also offers `decide_many`, `current_holders(subject_type, ids)` («Сейчас у»: `{stage, users[{id,name}], position, since, no_executor}` per running process), `pending_for_user(user_id)` (for the daily digest) and `start_process(..., preapproved=[{position_id, actor_id, label}])` — groups of those positions get no tasks, a stage made only of them closes at once with `stage_preapproved`; a position not on the route is `PreapprovalMismatch` (409). `latest_process_states(subject_type, ids)` (HR wave 3) returns the state of each subject's LATEST process in one query — `{canonical subject_id: state}`, subjects without processes are absent, empty input is `{}` with no query; a withdrawn subject is back to `draft` and only its process (`cancelled`) tells it from a never-sent one (the hire-order search in `hr` drops withdrawn orders this way). There is no
`ContentType` and no cross-app FK; the domain app hands over its model class
and callbacks at startup (`AppConfig.ready()` → `signoff.register_subject`),
so the dependency only ever points *domain → signoff*.

**Route shape.** A route is an ordered list of stages. Stages with the
**same `order` run in parallel**; different `order` runs sequentially. Each
stage names its HR positions explicitly. Their active employee accounts are
resolved when the process starts, and a `quorum` applies within each selected
position: `any` needs one holder of every position, while `all` needs every
holder of every position. **Any negative decision at any stage closes the whole process
immediately**; outstanding requests are marked `skipped`, not left hanging.
Exactly one active route per subject type (partial unique index).

**Three decisions, and the difference is the subject, not the mechanics.**
`approve` moves the round on; `reject` and `rework` both end it on the spot.
What they do to the approved *object* differs, and that is the whole point:

| decision | process | `approval_state` | object editable? |
|---|---|---|---|
| `approve` (last stage) | `approved` | `approved` | **no** |
| `reject`               | `rejected` | `rejected` | **no** — "this document won't do" |
| `rework`               | `rework`   | `rework`   | **yes** — "fix it and send it back" |
| `cancel` (initiator)   | `cancelled`| `draft`    | yes — not a decision at all |

Editability is enforced by the domain app calling
`Approvable.assert_editable()` first thing in every edit/delete service
(signoff cannot intercept writes to another app's tables — it owns the
column, the table's owner has to guard it), and it raises `SubjectLocked`,
a `SignoffError`, which the domain views already translate to 409. A decided
object is unlocked only by `POST /processes/{id}/rework`; it cannot be
re-submitted while locked either. With `signoff` disabled the lock lifts —
a disabled approval module stops *requiring* approval rather than freezing
everything mid-flight, which matters because unlocking runs through signoff.

**Signature stages.** Two independent stage flags cover "the author signs
last, with the signed PDF attached":

* `approver_kind` — `position` (the default: HR positions listed in the
  route, whose current active employees/accounts are resolved **at start**) or
  `initiator`, where the single approver is resolved **at start** from
  `ApprovalProcess.initiator_id`. It is deliberately *initiator*, not
  "creator": signoff cannot read a domain model's `created_by`, and in
  contracts the two are the same person by business process. Such a stage
  must carry **no** `position_ids` (409/422 otherwise), and its `quorum` is
  meaningless — there is exactly one task.
* `requires_attachment` — the stage can only be **approved** with a PDF
  already attached to the task (`ApprovalTask.file_id`). Rejection needs no
  document: there is nothing for the refuser to sign. Both flags are part of
  the start-time snapshot, so unticking them mid-flight does not release
  approvers who haven't decided yet.

There is no "final stage" concept: a process completes when the highest
`order` group is approved (`engine._advance`). A signature stage that isn't
last therefore silently degrades to an intermediate confirmation, so
`GET /routes/{id}` reports `initiator_stage_not_last` — a warning for the
editor, not a block (blocking would forbid ever appending a stage after a
signature). A signature stage on a process started **without** an initiator,
or whose initiator is deactivated, refuses the start with 409.

**Conditional branches.** A stage may carry a `condition` — a flat list of
predicates, ANDed, over *facts* the domain app supplies. Within an `order`
group, only stages whose condition matched enter the process; a stage flagged
`is_fallback` stands in when nothing in its group matched. There is no branch
model: the branch *is* the `order` group. Signoff never learns what a fact
means — the domain app registers `facts(subject_id)` and `fact_fields()`
alongside its other callbacks, and `GET /subjects` republishes the schema so
the route editor can render a dropdown of, say, countries.

```jsonc
// stage condition — [] means "always"
[{"field": "admin_country_id", "op": "in", "value": [1, 4]}]
// ops: eq | in | not_in | gt | gte | lt | lte
```

Branches are resolved **once, at start**, before the snapshot. An `order`
group that ends up empty **refuses the start with 409** rather than silently
skipping a whole tier of approvers — the single most dangerous outcome here
is a budget quietly reaching final sign-off without financial control.

Stages are **snapshotted onto the process at start**, so editing a route —
or the subject — never disturbs approvals already in flight.

**Scopes and approver kinds (added for the form builder).** A route may be
limited to a *scope* inside its subject type (`ApprovalRoute.scope`, `""` =
the whole type — how contracts still works). The domain app names the scope
of an object (`Subject.scope_of`) and lists the scopes that exist
(`Subject.scopes`); the form builder uses `template:<id>`, so «Отпуск» and
«Закуп» get different routes for the same `RequestInstance` type. The active
route is unique per `(subject_type, scope)`; `GET /routes/{id}` returns the
`fields` and `approver_fields` of *its* scope for the editor. Besides
`position` and `initiator`, a stage can now name approvers directly
(`approver_kind: "users"` + `user_ids`, checked active at configuration) or
ask the object itself (`"subject"` + `approver_key` — one of the keys the
app declared in `Subject.approver_fields`; the engine calls
`Subject.approvers(subject_id, key)` at start). A stage carries exactly the
setting of its kind; anything else is 409 on save. `Subject.on_event` fires
after commit (`stage_activated`, `task_decided`, and the final state) so the
domain can push SSE or write its own feed without knowing engine internals.

A stage has three gates on `approve`, none on reject/rework:
`requires_attachment` (a PDF on the task), `requires_comment` (a non-blank
comment) and **`requirement_key`** — something must be *done on the object*
before the stage closes (a field filled in, a scan attached). The engine
knows only the key: `Subject.requirement_fields(scope)` lists what an app
can be asked for (`GET /subjects` and `GET /routes/{id}` expose them as
`requirement_fields`; an unknown key is 409 on save), and
`Subject.check_requirement(subject_id, key)` answers `None` (satisfied) or a
human sentence that becomes the 409 body («На этапе «Поиск поставщика»
сначала нужно: …»). The key is snapshotted into the process stage; process
stages and inbox rows carry `requirement_label` so the person sees it before
clicking. `signoff.interface.pending_requirement_keys(user_id, subject_type,
subject_id)` tells a domain whose working stage is running right now — that
is how `approvals` decides who may fill approver-filled fields.

**Who edits routes (`editor` below).** The platform admin (`is_elevated`) edits every route; a subject type may also name its own editors with `register_subject(route_editors=fn(token) -> bool)`. BPP does: routes of `bpp.*` documents are edited by holders of `bpp.routes` `edit` — ФД and АДМ (В-09, `access/0018`). Every route and stage handle checks the type of *its* route, so a BPP editor gets 403 on any other route.

| Endpoint                                    | Method | Auth | Notes |
|---------------------------------------------|--------|------|-------|
| `/api/signoff/v1/enums`                     | GET    | jwt   | Choice labels for quorum, `approver_kind`, and every state enum — process, stage, task, and the subject's own `approval_state` |
| `/api/signoff/v1/subjects`                  | GET    | jwt   | Registered subject types, their labels, `has_active_route`, and `fields[]` — the facts that type allows branching on, with `options` for `choice` fields. This is what the route builder picks from |
| `/api/signoff/v1/routes`                    | GET    | editor | `?subject_type=&is_active=` — a non-admin gets only the types they may edit (none → 403; a `subject_type` they may not edit → 403) |
| `/api/signoff/v1/routes`                    | POST   | editor | 409 if the subject type isn't registered, or a second active route |
| `/api/signoff/v1/routes`, `/routes/{id}`    | POST / PATCH | editor | Route flags (BPP D-21), all off by default: `forbid_self_approval`, `reject_comment_min` (0 = no minimum), `lazy_resolution`, `skip_unmatched_groups` (a group whose conditions all miss and that has no fallback is skipped instead of 409; no stage left → the process is approved at once, D-18), `no_executor_notify_position_ids[]`, `escalation_position_id`, `self_skip_notify_position_ids[]` — HR positions, checked to exist (409). PATCH applies only the sent fields; `escalation_position_id: null` clears it. The card also returns `*_positions` `{id, title}` for labels. Flags are snapshotted into `process.route_flags` at start |
| `/api/signoff/v1/routes/{id}`               | GET / PATCH, DELETE | editor | GET also returns `coverage_gaps[]` — `choice` values with no branch in their group — and `initiator_stage_not_last`. Both are warnings for the editor, not blocks; the list endpoint omits them (too costly per row) |
| `/api/signoff/v1/routes/{id}/stages`        | POST   | editor | `{order, name, quorum, position_ids[], positions[]?, condition?, is_fallback?, approver_kind?, requires_attachment?}`; ≥1 HR position for `position` and **none** for `initiator` — both enforced by the schema (422). `positions[]` — `{company, position_id}` pairs, a position of an ancestor company (B8.1, see below). Unknown ids or a company that is not own/ancestor → 409. The current active employee/account holders are resolved only when the process starts. |
| `/api/signoff/v1/stages/{id}`               | GET / PATCH, DELETE | editor | PATCH replaces `position_ids` **wholesale**; omitting the key leaves them alone. Same for `condition` — omit to keep, send `[]` to clear. Switching `approver_kind` to `initiator` clears the position list; sending a non-empty list alongside it is a 409. The last stage of a route can't be deleted |
| `/api/signoff/v1/processes`                 | GET    | jwt   | `?subject_type=&subject_id=&state=&initiator_id=` |
| `/api/signoff/v1/processes`                 | POST   | admin | Deliberately narrow — it accepts *any* `subject_id` of any type and so would bypass domain permissions. **The real submit path is the domain endpoint** (`/api/contracts/v1/budgets/{id}/submit`, …) |
| `/api/signoff/v1/processes/{id}`            | GET    | jwt   | Full card: stages, tasks, approver names, subject title/url, plus `subject_facts` and each stage's `condition`/`matched_by` (`always`\|`condition`\|`fallback`) — the record of *why* these approvers |
| `/api/signoff/v1/processes/{id}/cancel`     | POST   | jwt   | Initiator **or** admin — checked on the row. Cancel ≠ reject: the object returns to `draft` |
| `/api/signoff/v1/processes/{id}/retry-executors` | POST | admin | Re-resolve `no_executor` stages of the current group (lazy routes, ТЗ §16.1 п.5) → `{found, process}`. Beat does the same every 15 min (`signoff.retry_no_executor`) |
| `/api/signoff/v1/processes/{id}/rework`     | POST   | jwt   | `{comment?}` — return an **already decided** object for rework, the only way to unlock an `approved`/`rejected` row for editing. **Approver of that process or admin** (initiator deliberately excluded — that would override someone else's decision); 409 while the round is still running (use the `rework` decision or cancel instead), 409 if the object is already open. The process moves to state `rework`, keeps its original `finished_at`, and the rework is journalled as a `reopened` event |
| `/api/signoff/v1/tasks/batch-decision`      | POST   | jwt   | `{task_ids[], decision, comment?}` — one decision over many tasks, **or** `{items: [{task_id, decision, comment?, option_key?}]}` — each with its own comment and vote option (BPP B1.3, `interface.decide_many`); exactly one of the two shapes, else 422; per-task `{task_id, ok, error?}`, no shared transaction |
| `/api/signoff/v1/tasks/mine`                | GET    | jwt   | The inbox. Only `pending` tasks on **active** stages — a request on a stage the process may never reach is not "waiting on you". Each row carries `stage_order`/`stage_count` ("step 2 of 4") so a user who holds several consecutive stages — the buyer's checklist on a purchase request — can tell their tasks on one subject apart |
| `/api/signoff/v1/tasks/{id}/decision`       | POST   | jwt   | `{decision: "approve"\|"reject"\|"rework", comment?, option_key?}`. With route flags: `reject`/`rework` whose comment is shorter than `reject_comment_min` → **422** (BR-060); the process author deciding under `forbid_self_approval` → **403** (BR-061). **`option_key`** — when the subject offers variants (process card `options`, today: an agreement with alternative offers, ТЗ §12), `approve` must name one of their `key`s → **422** «выберите…» without it, 422 «обновите страницу» for an unknown key, 422 with the subject's reason if the variant no longer fits (withdrawn, budget exceeded); ignored for reject/rework. The vote is stored on the task (`option_key`, `option_label` in the card), handed to the subject's `on_option` in the same transaction, and the subject reads the **last stage's** vote on approval. `batch-decision` never guesses a variant — such tasks fail there with the same error. The **named approver** decides; an admin token on someone else's task gets 409. On a `requires_attachment` stage, approving before the document is uploaded is a 409 (neither negative decision needs the PDF). `reject` and `rework` both close the whole round from that stage; they differ only in the subject: rejected stays locked, reworked becomes editable again |
| `/api/signoff/v1/tasks/{id}/attachment`     | POST   | jwt   | **multipart**, field `file` — the PDF for a `requires_attachment` stage, uploaded *before* the decision (the upload must not sit inside the transaction holding the process lock). Only the task's own addressee: **no admin override**, since uploading for someone else would forge their signature. PDF-only and ≤25 MB by media_files scope policy (`signoff_doc`, magic-byte checked) → 415/413 pass through verbatim. Re-uploading replaces the previous file while the task is still pending |
| `/api/signoff/v1/positions/companies`       | GET    | editor | B8.1: companies whose positions a route of this company may use — `[{slug, name, own}]`, own first, then **active** ancestors by `Company.parent`, nearest first |
| `/api/signoff/v1/positions`                 | GET    | editor | `?company=<slug>` (empty — own) → `[{id, title, department_name, is_active}]` of that company's schema. A company that is neither own nor an ancestor → 404. The route editor reads positions here, not from the HR API, which serves only the request's company |
| `/api/signoff/v1/tasks/mine/all`            | GET    | jwt   | B8.1: the inbox across the user's companies — the current one, companies with a membership, and companies **below** the current one (a holding director's tasks live in the subsidiary's schema). Rows are `tasks/mine` rows plus `company {slug, subdomain, name, url, current}`, `can_enter` (membership — «Open in <company>»), `direct_allowed`/`direct_blocker` (may be decided right here, or why not) and `process_path`. Inactive companies, ones without a schema or with `signoff` off are skipped |
| `/api/signoff/v1/companies/{company}/processes/{id}` | GET | jwt | B8.1: process card of a subsidiary, opened from the holding — the full process card plus `summary` (the subject's `Subject.summary`: header fields and positions as ready strings), `my_task_id`, `direct_allowed`/`direct_blocker`, `can_enter` and `company`. `{company}` not strictly **below** the request's company, or no task of this user in the process → 404 |
| `/api/signoff/v1/companies/{company}/tasks/{id}/decision` | POST | jwt | B8.1: decide one's own task of a subsidiary **from the holding** — body as `tasks/{id}/decision`. Runs the engine in the subsidiary's schema, so the subject's status, KPI and notifications land there; the event payload records `decided_from`. Company not below / not your task → 404; `signoff` or the subject's submodule off in the subsidiary → 503; the subject type doesn't support it (`cross_company_decisions`) or the route's `allow_direct_decisions` is off → 403; the stage needs an approver's PDF or a variant vote → 409; the usual 422/409 otherwise (the BPP budget check runs as usual) |

**Approval across companies (BPP B8.1).** Directors sit on the holding's
staff, subsidiaries don't have them, so a subsidiary route's stage may stand
on a position of an **ancestor** company: `positions[]` of `{company,
position_id}` on stage create/update (alongside `position_ids[]` of the own
company — the two are summed; on PATCH sending either replaces the whole
list), and on the route `escalation_position_company`,
`no_executor_notify_foreign[]`, `self_skip_notify_foreign[]`. Only the own
company and active ancestors are accepted (409 otherwise); the holders —
including acting holders — are resolved in the holding's schema, while the
process and its tasks stay in the subsidiary's. An unavailable company of a
position (archived, no schema, `hr` off, no longer an ancestor) refuses the
start without `lazy_resolution` and puts the stage into «Нет исполнителя» with
the reason (`no_executor` event `unavailable`) with it. One person holding two
positions of a stage gets **one** task (`also_positions`) and their decision
counts for both. Two ways to decide: by default the user opens the task in
the subsidiary (needs a membership there — BPP A8.1); with the route flag
`allow_direct_decisions` (live, **not** snapshotted — it takes effect at once,
including running processes; only for subject types registered with
`cross_company_decisions`, today the five BPP documents) right from the
holding via the two endpoints above.

`subject_title` / `subject_url` on process cards and inbox rows come from the
domain app's `describe` callback — signoff cannot name a row it isn't allowed
to import. For contracts those URLs are `/contracts/budgets/{id}`,
`/contracts/counterparties/{id}`, `/contracts/agreements/{id}`; **those SPA
routes do not exist yet.**

**409 Conflict** covers: no route configured, the object is already under
approval, every approver on a stage is deactivated, no branch matched in a
group (and no fallback), a condition naming a fact the subject doesn't
supply, the process is closed, the task is addressed to someone else, it was
already decided, a signature stage with no (or a deactivated) initiator,
approving a `requires_attachment` stage with no document, or attaching one to
a stage that doesn't ask for it. `403` is only ever a permissions answer; `422` only ever
a schema one (an unknown condition operator lands here, not in 409).

---

## `apps.access` — `/api/access/v1`

Roles-and-permissions engine — stage-2 spec
(`docs/plans/2026-08-29-stage2-access-and-roles-spec.md` §4) frozen contract.
A role is a named set of function-registry entries (`node → depth flags`,
one of `view/create/edit/delete`); a position normally carries a set of
roles (`PositionRole`) — a personal `RoleAssignment` on a user is the
exception, for what a position can't carry (acting head, temporary
widening). **For a group of companies, cross-company access by position is
now also the normal path** (customer decision, 2026-09-15 — see block C
below and stage2-spec §1.2), not just within one company. The module-level
`level` (`none|read|write|admin`) inside `permissions` is a *projection* of
the finer `depth` map, kept for routing and the `api_view(module=)` gate —
`depth` is the source of truth for hiding individual fields/buttons.

| Endpoint | Method | Auth | Notes |
|---|---|---|---|
| `/api/access/v1/me` | GET | jwt | Caller's resolved permissions in the request's company — fields below |
| `/api/access/v1/functions` | GET | access/read | Function-registry tree (`module → function → field`) + flat page list, for the roles/permissions editor |
| `/api/access/v1/roles` | GET, POST | GET jwt (open); POST access/admin + superuser | Role catalog, `RoleRead.company_slug` included. A role with empty `company_slug` is shared by the group and acts the same in every company, so every catalog write is superuser-only. A role with `company_slug` set belongs to one company (block I.2 — today the named `hr-custom-*` roles of the rollout, migrations `access/0009`/`0010`): GET lists the shared roles plus those of the request's company; a superuser sees all |
| `/api/access/v1/roles/{id}` | PATCH, DELETE | access/admin + superuser | 409 deleting an `is_system` role |
| `/api/access/v1/roles/{id}/permissions` | GET, PUT | GET access/read; PUT access/admin + superuser | Depth flags per registry node for this role. GET of another company's role → 404, as if it didn't exist (PUT is superuser-only anyway) |
| `/api/access/v1/roles/{id}/holders` | GET | jwt (access/read) | Who holds the role — `position` (via `PositionRole`, fix by editing the position) vs `personal` (`RoleAssignment`, fix by editing the assignment) — named so a role can actually be unassigned before deletion. Another company's role → 404 |
| `/api/access/v1/roles/{id}/copy` | POST | access/admin + superuser | Duplicate a role's permission set under a new code/title; the copy keeps the source's `company_slug` |
| `/api/access/v1/positions/{position_id}/roles` | GET, PUT | GET jwt (open); PUT access/admin + `admin=True` | Roles carried by a position — the normal path, including the cross-company one described below. 422 for a role of another company — refused on every path that grants a role: this service check, and `PositionRole.clean()`/`RoleAssignment.clean()` for django-admin |
| `/api/access/v1/assignments/{user_id}` | GET, PUT | GET access/read; PUT access/admin + `admin=True` | Personal role assignments — the exception path. 422 for a role of another company, as above |

**`GET /me` response** (`MeRead`):

| Field | Type | Notes |
|---|---|---|
| `company` | `string \| null` | `null` outside a company context — transitional mode (roadmap §3), not an error |
| `permissions` | `{module: {level, scope}}` | Module-level projection; drives routing and `api_view(module=)` |
| `depth` | `{node: flags[]}` | Full picture by function-registry node; project fields/buttons by this, not by `permissions`. The client resolves a node by looking it up, then its ancestors — the first entry found is the answer (`frontend/src/lib/auth/permissions.ts::depthFor`). So the map carries a node only where its effective depth **differs** from what the client would inherit: an explicit role row equal to its ancestor's depth is left out, and a deny under a granted ancestor comes as an **empty list** (`hr.employees: ["view"]` + `hr.employees.salary: []`, the sub-node denies of `access/0008`) — the only case where `[]` means something; a node with no rights anywhere up the tree is simply absent. Sub-node `hr.employees.transfer` (transfer, change of position, dismissal — `edit` for `hr-senior`/`hr-lead`, deny for `hr-junior`/`hr-middle`) is one of those nodes |
| `hidden_pages` | `string[]` | Pages the role explicitly vetoes; a page not listed here follows the ordinary rules regardless of depth |
| `subordinate_companies` | `string[]` | Companies *below* this one in the ownership tree where the caller is manager by external hierarchy (`hr.Position.is_manager`/`external_hierarchy`, block B). Display only — doesn't filter data (stage2-spec §7) |
| `inherited_from` | `string[]` | **New in block C.** Companies *above* this one whose serving position (`hr.Position.serves_subsidiaries`) contributed part of `permissions`/`depth` above. Sorted; empty for a superuser and for anyone inheritance gave nothing. Ancestors are not mutually exclusive (customer decision 7) — a serving grandparent and a serving parent both contribute, so this can carry more than one slug |

**Holding rights in subsidiary companies (block C).** A position marked
`serves_subsidiaries=True` (separate from `is_manager`/`external_hierarchy`
— "runs the group's back office" and "manages people" are different
questions) carries its roles into every company below its own in
the ownership tree (`apps.access.services.inheritance`, walking `parent`
upward from the request's company, not the reverse): company-scoped,
unioned across every serving ancestor, and an archived ancestor is skipped
without stopping the walk further up. **This grants rights only** — the
holder still needs an explicit `CompanyMembership` in the subsidiary to get
a token for its subdomain at all (customer decision 3); `manage.py
company_grant --serving` grants it in bulk for a company, and the metric
`htqweb_access_serving_holders_without_membership` (`htqweb-domains`
dashboard) tracks who was marked serving but never actually granted
membership — the gap is invisible from the position screen alone otherwise.
A subsidiary can see (but not revoke) who from above holds rights in it via
`GET /api/companies/v1/companies/{slug}/external-holders` — see
`apps.companies` below.

---

## `apps.companies` — `/api/companies/v1`

Company registry for the schema-per-company tenancy design (CLAUDE.md,
"Мультикомпанейность"): `Company`, `CompanyModule` (per-company kill switch
layered on top of `apps.core.models.ServiceStatus`), `CompanyMembership`
(who may work in which company). `TENANT_APPS = (hr, tasks, contracts,
signoff)` live in `co_<slug>` schemas; `companies` itself lives in `public`
and needs no `X-HTQ-Company` header.

**Two auth shapes.** Read/write routes go through `api_view(module=
"companies", level="read"|"write")` — the caller needs that access level
for the `companies` module (`apps.access`), same mechanism as every other
domain. Archive, restore, bankruptcy and membership revocation are **platform-level**
instead: `api_view(admin=True)` (staff-or-superuser) plus an explicit
`is_superuser` check inside the view (`deny_unless_platform_admin`) — a
plain staff token gets 403. Archive/restore/bankruptcy/revoke are
irreversible-ish enough (archive turns every write on the company's
subdomain into a 403 `company_archived` — for everyone, superuser included, except `GET`/`HEAD`/
`OPTIONS` and the token endpoints — and every read of the company's data on
it into a 404 for anyone but a superuser: anonymous (`auth=None`) handlers of
the tenant apps (`hr`, `tasks`, `contracts`, `signoff`, e.g. HR share links)
404 too, while anonymous handlers of shared apps — signed file URLs,
messenger attachments, avatars, meeting recordings — keep answering, since
they read `public`, not the company's schema, and are signature-protected;
`django-admin` doesn't get even that exception and
404s regardless of who's asking, because the check runs before Django's own
session/auth middleware can tell; bankruptcy does all that and also hands
every member a membership in the successor, which restore does not take
back; revoke locks someone out) that "elevated"
isn't a high enough bar.

⚠️ **The module gate alone is company-blind.** `api_view(module=…)` resolves
the caller's level in *the caller's own company* (`current_company_or_none()`)
and never looks at the `{slug}` path segment being read or mutated — so on
its own it would let a `companies` writer in company A rename, re-parent, or
flip a module of company B, and let a `companies` reader in company A list
company B's module states or membership roster (`username`/`full_name`/
`email`). The final review of Block A caught this; the fix (present in the
rows below) is a second, explicit check inside the view: `PATCH
/companies/{slug}`, `PATCH …/modules/{app_label}` and `POST …/memberships`
additionally call `deny_unless_platform_admin` (same helper archive/restore
use — the registry is run by the platform administrator, not by peer
companies), and `GET …/modules` / `GET …/memberships` additionally call
`deny_unless_own_company`, which passes for a superuser or for the company
named in `X-HTQ-Company` and 403s everyone else. **A company's own
sub-resources (modules, memberships) are visible to that company and to the
platform administrator only.**

| Endpoint                                                | Method | Auth              | Notes |
|----------------------------------------------------------|--------|-------------------|-------|
| `/api/companies/v1/me`                                    | GET    | jwt               | Companies where the caller holds an active membership **with login allowed** (`login_allowed`, below) in an active company, ordered `-is_default, name`; `[{slug, subdomain, name, kind, is_default, is_current, bpp_data_company_slug, bpp_data_company_name}]` (the last two — where the company keeps its BZO data, below; the name travels here because the caller may have no login there and so no row for it) — the SPA builds a company's host from `subdomain ?? slug` (switcher, `/companies/choose`); no module gate — every signed-in user needs this to switch companies. A superuser additionally gets every archived company in the registry appended, membership or not, each row carrying `is_archived: true` (`false` on every other row). An archived company is read-only: any method there but `GET`/`HEAD`/`OPTIONS` (the token endpoints excepted) is refused with 403 `company_archived` for everyone, and of the safe methods only a superuser gets through to read it — see [the archive spec](docs/plans/2026-09-25-archive-read-only-spec.md) |
| `/api/companies/v1/companies`                              | GET    | jwt (companies/read)  | `?status=all\|active\|archived`, default `all` |
| `/api/companies/v1/companies/tree`                         | GET    | jwt (companies/read)  | Active companies only, nested by `parent_slug`. A node whose parent got archived becomes a root instead of disappearing from the tree |
| `/api/companies/v1/companies/{slug}`                       | GET    | jwt (companies/read)  | 404 `not_found` for an unknown slug |
| `/api/companies/v1/companies/{slug}`                       | PATCH  | jwt (companies/write) + superuser | `{name?, kind?, country?, parent_slug?, show_external_holders?, subdomain?, bpp_data_company_slug?}` — `bpp_data_company_slug`: where the company keeps its BZO data (below), `""`/`null` — at home, omitted — untouched; 422 `bpp_data_company_invalid` / `invalid`. `slug` itself never changes: it names the Postgres schema and is the company's value in tokens and role assignments. `subdomain` is the short host label (block I.2); `""`/`null` removes it (the company goes back to its slug-host), an omitted key leaves it alone; reserved labels (`www`, `api`, `admin`, `mail`, `static`, `cdn`, `grafana`, `media`, `sfu`, `ws`, `localhost`) and a label equal to another company's slug (or a slug equal to another's alias) are refused by `Company.clean()` → 422 `invalid`. A changed alias takes effect within the 5-second registry cache. `parent_slug: null` clears the parent; omitting any key leaves it alone (`model_fields_set`, not a `None` check). 422 `parent_not_found` / `parent_cycle` / `invalid`. `deny_unless_platform_admin` inside the view — see the company-blind-gate note above |
| `/api/companies/v1/companies/{slug}/archive`               | POST   | admin (superuser)     | Idempotent. 409 `last_active` if this is the only company with `status=active` — see below. Rebuilds holding views |
| `/api/companies/v1/companies/{slug}/restore`                | POST   | admin (superuser)     | Idempotent. Clears `successor` (the restored company lives on its own again); memberships already granted in the successor by a bankruptcy are **not** revoked. Rebuilds holding views |
| `/api/companies/v1/companies/{slug}/bankrupt`               | POST   | admin (superuser)     | Bankruptcy with a successor ([spec](docs/plans/2026-09-26-company-bankruptcy-spec.md), `lifecycle.bankrupt_company`; same operation as `manage.py company_bankrupt`). Body `{successor: "<slug>", dry_run?: false}`. Every member of `{slug}` with an **active** account gets a membership in the successor (`membership_service.grant_membership` — the new membership comes with `employee-basic`; a member whose default company was `{slug}` gets `is_default` on the new one; members already in the successor are left alone), then `{slug}.successor` is set and the company is archived (read-only) with a holding-view rebuild. **Only membership moves** — `hr` cards, equipment and contracts stay in the archive. Response `{company: CompanyRead, successor: CompanyRead, members_total, members_granted, members_already, archived, dry_run}`; `dry_run: true` counts and changes nothing (`archived: false`). Idempotent for the same pair: a repeat grants whatever is missing; `archived: false` when the company was already archived. An already-archived company without a successor can still be bankrupted. 403 for anyone but a superuser (a staff token included — `deny_unless_platform_admin`); 404 `not_found` for an unknown company or successor; 409 `successor_conflict` if the company already has a *different* successor, 409 `holding_stale` if the holding views could not be rebuilt (memberships and `successor` are already saved at that point; the views are finished by `manage.py migrate_companies`); 422 `successor_invalid` if the successor is the company itself or isn't active, 422 on a malformed body |
| `/api/companies/v1/companies/{slug}/modules`                | GET    | jwt (companies/read), own company only | One row per `KNOWN_SERVICES` entry: `{app_label, enabled, message, is_core}`. No stored `CompanyModule` row means enabled. `deny_unless_own_company` inside the view — see the company-blind-gate note above |
| `/api/companies/v1/companies/{slug}/modules/{app_label}`    | PATCH  | jwt (companies/write) + superuser | `{enabled, message?}`. 422 if `app_label` isn't in the platform service registry; 409 if it's one of `CORE_MODULES` — core modules can't be switched off per company at all. `deny_unless_platform_admin` inside the view — see the company-blind-gate note above |
| `/api/companies/v1/companies/{slug}/memberships`            | GET    | jwt (companies/read), own company only | `[{user_id, username, full_name, email, is_active, is_default, login_allowed}]`. Account fields joined in via `apps.users.interface.get_users_brief`. A membership whose account got deleted still shows, with blank account fields, rather than being hidden — a hidden row can't be revoked. `deny_unless_own_company` inside the view — see the company-blind-gate note above |
| `/api/companies/v1/companies/{slug}/memberships`             | POST   | jwt (companies/write) + superuser | `{user_id, is_default?}`. 422 if `user_id` doesn't resolve via `get_user_brief`. Idempotent on `(company, user_id)`: 201 on first grant, 200 on repeat, never a second row. `deny_unless_platform_admin` inside the view — granting membership hands out a legitimate `company` claim and that company's whole tenant schema, see the company-blind-gate note above |
| `/api/companies/v1/companies/{slug}/memberships/{user_id}`   | DELETE | admin (superuser)     | 409 `self_revoke` — can't revoke your own membership over HTTP (locking yourself out is one click; getting back in needs `manage.py company_grant` from a console). 404 if there's no such membership |
| `/api/companies/v1/companies/{slug}/memberships/{user_id}`   | PATCH  | admin (superuser)     | `{login_allowed: bool}` → `MembershipRead`. A member without login (decision 19.10) stays in the company — roles, notifications, employee pickers — but gets no token for its host (login and refresh, `companies.interface.user_may_enter_company`), is missing from `GET me` and can't be anyone's default company (closing login clears `is_default`). 409 `self_revoke` — can't close your own login; 404 if there's no such membership. Takes effect at once (the membership cache entries of the user are dropped); an access token already issued for that host lives out its TTL, as with a revoked membership |
| `/api/companies/v1/companies/{slug}/external-holders`         | GET    | jwt (companies/read), own company only | Block C. Who from a company *above* this one in the ownership tree currently holds rights here through a serving position (`hr.Position.serves_subsidiaries` → `apps.access.services.inheritance`) — `[{full_name, home_company, position, modules: [{module, level}]}]`, exactly those four fields and nothing else (no email/phone/department — this is holding-staff data disclosed to the subsidiary). `deny_unless_own_company`, same as the membership roster. 403 with a body (not an empty list — an empty list would mean "nobody from outside holds rights here", which would be false) when `Company.show_external_holders` is off for this company |

**`show_external_holders`** (`CompanyRead`/`CompanyPatch`, migration `companies/0004`, default `true`) is a per-company, platform-admin-only setting: it controls whether a subsidiary can *see* who from a parent company holds rights in it via the endpoint above — it does not control the access itself, and a subsidiary cannot turn it off for itself (customer decision 4, block C). Defaulting to on is deliberate: hiding it by default would hide the fact of access from the company whose data is actually being read.

**`successor_slug`** (`CompanyRead`, read-only; a model property like `parent_slug`) is the slug of the company that took over a bankrupt one, `null` otherwise. It is set only by `POST …/bankrupt` / `manage.py company_bankrupt` and cleared by restore; the registry screen shows it on the company card as a «Преемник» row with the successor company's name.

**`subdomain`** (`CompanyRead`, `MyCompany`, `CompanyPatch`; migrations `companies/0005` field, `0006` seeds `hi-tech-qazaqstan → htq`, `hi-tech-systems → hts`, `kazakhstan-engineering-group → keg`, `hi-tech-group → group`; CLI `company_create --subdomain`) is the company's short host label, `null` when the company lives on its slug. It decides only which host resolves to the company (see "Company context" in the authorization rule above); links that must open a company page from outside — HR share links — are built by `apps.companies.interface.public_url(slug)` as `https://<subdomain or slug>.<host of PUBLIC_BASE_URL>`. Rollout checklist (DNS, origin certificate, `SFU_ALLOWED_ORIGINS`, order of commands, checks): [docs/deploy/subdomains-runbook.md](docs/deploy/subdomains-runbook.md).

**`bpp_data_company_slug`** (`CompanyRead`, `MyCompany`, `CompanyPatch`; migration `companies/0008`, decision 19.10) — the company keeps its BZO module in another company: Hi-Tech Group LTD (project managers) works on the data of the head office Hi-Tech Qazaqstan (directors, accountant), so there is one budget, one set of requests, agreements and invoices and nothing to keep in sync. Requests from the delegating company's host that belong to BZO run in the **data company's schema** (`htqweb/middleware/company_context.py` + `htqweb/tenancy/bpp_delegation.py`): `/api/bpp/…` (except `/api/bpp/v1/holding/` — the group summary reads the holding views of its own host), `/api/project/…`, `/api/files/v1/bpp.…` (the file folders of BZO documents) and `GET /api/signoff/v1/processes?subject_type=bpp.…` (the «Ход согласования» tab). Everything else — `hr`, `tasks` (task boards included), the company's own approvals — stays in the company of the host. For such a request `request.company` **is the data company** — node rights inside the BZO, «Проекты» and project-structure services, exports and idempotency keys are computed there — while the company of the host stays in `request.address_company`: the token's `company` claim (the token was issued for the own host), the archive rule and the module switch are checked against it. Therefore **rights to BZO are those in the data company**, so roles have to be granted there; a project manager with `bpp-pm` there sees only their own projects from their own host. `GET /api/access/v1/me` on the delegating host reports the `bpp`/`project` levels and their nodes from the data company (`apps/access/services/bpp_delegation.py::merge_me`) — except `project.board`, which opens task boards and so follows the roles of the own company. The module switch `bpp` is checked at **both** companies (503 if it's off at either); an archived or missing data company answers 404. Setting the link is refused (422 `bpp_data_company_invalid`) when the data company doesn't exist or isn't active, when `bpp` is off at either of them, or when the delegating company has «Проекты» of its own (they would disappear from view); `Company.clean()` refuses the company itself and chains (a data company can't delegate further, a delegating one can't host). The notification bell of the delegating host also shows notifications of the data company to a user who can't log in there, and the daily digest links such a user to their own host. Opening an approval process by its id (`/api/signoff/v1/processes/{id}`) is **not** routed — the path doesn't say it's BZO.

**`login_allowed`** (`CompanyMembership`, migration `companies/0008`, default `true`) — see `PATCH …/memberships/{user_id}` above. Linking an `hr` card to an account in a company (`hr.services.employee_service.ensure_company_membership`) grants a membership **without login** when the person already logs into a company that keeps its BZO here: a project manager of LTD «just is» on the head office's staff, so its directors can pick them as a project manager, but they cannot log into the head office.

**No HTTP company creation, on purpose.** `provision_company` runs a fresh
schema plus four apps' worth of migrations (~1 minute) before it's done;
`gunicorn --timeout 60` would kill the worker mid-DDL. Creation stays
CLI-only — `manage.py company_create`. Archive/restore/bankruptcy stay over HTTP
because they're a status flip (bankruptcy adds a membership row per member)
and a view rebuild, not DDL.

**Archiving the last active company is refused, not silently allowed.**
`archive_company` returns 409 `last_active` when the target is the only
company with `status=active`: for as long as the transition mode holds
(`docs/plans/2026-09-14-group-structure-roadmap.md` §3 — currently one
live company, "Hi-Tech Qazaqstan"), archiving it would leave the platform
with no active company to write to — every route on it, `contracts`/
`signoff` included, resolves its schema from the company on the request,
and a schema only a superuser can read (and nobody can write) isn't a
schema the platform can run on.

---

## `apps.project` — `/api/project/v1`

«Проект» модуля БЗО (тенантная аппка, D-02). Гейт `module="project"`; поверх
него — узлы: создание и правка — `project.projects` (`create`/`edit`),
участники — `project.members` (`edit`), иначе 403 `E-ACC-01`. Видимость: без узла
`project.all` (у роли ПМ его нет) список, карточка и участники ограничены
проектами, где вызывающий участник; чужой проект — 404, как несуществующий.
Держатель `project.structure` (`edit`) видит все проекты, как с `project.all`.

| Метод и путь | Что делает |
|---|---|
| `GET projects` (`?q=`, `?mine=1`) | Поиск без архива; `mine=1` — только где я участник |
| `POST projects` | Создать; повтор кода — 422 `E-PRJ-01`, конец раньше начала — 422 `E-VAL-01` (поле `date_end`) |
| `GET` / `PATCH projects/<id>` | Карточка (со сроками `date_start`/`date_end` и кодом записи в 1С `ext_1c_ref` — тот же ключ принимают `POST` и `PATCH`; уникален среди непустых в компании и хранится в нижнем регистре — сервис приводит GUID сам, `project/0003`; занятый — 422 `E-PRJ-01`) / правка (смена руководителя добавляет его в участники). Название, статус, сроки и руководителя повторяет доска задач проекта и принимает любую правку (D-02, решение 01.10: «Проект» главный) — название, занятое другой доской, она получает с кодом проекта. Конец раньше начала — 422 `E-VAL-01` (поле `date_end`). `409 E-PRJ-04` — отказ соседа, повторяющего поля «Проекта»; доска задач так не отказывает |
| `GET` / `POST projects/<id>/members` | Список `user_id` / добавить участника |
| `DELETE projects/<id>/members/<user_id>` | Снять участника; руководителя — 422 `E-PRJ-02` |
| `GET user-names` (`?ids=1,2,3`, до 200) | ФИО из учёток `users` — `{id строкой: ФИО}` — только для руководителей и участников проектов, ВИДИМЫХ вызывающему (без `project.all` — где он участник; не справочник пользователей); id не из цифр ASCII или больше int4 пропускаются; чужие и невозможные id в ответ не попадают. Подписи карточки «Проекта» у ролей без кадровых прав (`hr/v1/employees` им — 403) |

### Проектная структура

Спек — [docs/plans/2026-10-06-project-structure-spec.md](docs/plans/2026-10-06-project-structure-spec.md).
Своя у каждого проекта и не связана с кадровой схемой `hr`: справочник
проектных ролей компании (уровень L1–L4, часть по умолчанию), места (роль,
часть «Офис»/«Объект», руководитель — другое место строго выше по уровню,
план людей, закрытие датой) и назначения сотрудников (`hr.Employee.id`, с/по
включительно). Видит структуру тот, кто видит проект; правит руководитель
своего проекта (`manager_user_id`, без узла) или держатель `project.structure`
(`edit`, `EXPLICIT_ONLY`: ФД, ТД, ОД, ГД, АДМ, `hr-lead`; `access/0024`),
справочник — держатель `project.roles` (тот же круг). Ошибки: `409 E-PRJ-05` —
правила дерева, плана и дат; `422 E-PRJ-06` — сотрудник не действующий;
`409 E-PRJ-07` — справочник (имя занято, роль на местах — не удалить и не
сменить уровень).

| Метод и путь | Что делает |
|---|---|
| `GET project-roles` (`?active=1`) | Справочник ролей `[{id, name, level, default_part, sort_order, is_active}]` |
| `POST project-roles`, `PATCH`/`DELETE project-roles/<id>` | Завести / изменить (в т.ч. `is_active`) / удалить неиспользуемую роль — узел `project.roles` |
| `GET projects/<id>/structure` (`?on=ГГГГ-ММ-ДД`, по умолчанию сегодня) | `{project_id, on, can_edit, slots: [{id, role: {id, name, level}, part, title, parent_id, planned_headcount, actual_headcount, closed_on, assignments: [{id, employee_id, full_name, position_title, date_from, date_to, dismissed}]}]}` — места, открытые на дату, и назначения, действующие на неё; `dismissed` — уволен или удалён из кадров |
| `POST projects/<id>/slots` | `{role_id, parent_id?, part?, title?, planned_headcount?}` → `{id}`; без `parent_id` — только L1 |
| `PATCH slots/<id>` | `parent_id` (присланный `null` — без руководителя), `part`, `title`, `planned_headcount` (не ниже людей сегодня), `closed_on` (без людей на эту дату и открытых подчинённых); закрытое место не правится |
| `POST slots/<id>/assignments` | `{employee_id, date_from, date_to?}` → `{id}`; лимит плана на всём периоде, тот же сотрудник на месте без пересечения дат; сотрудник с учёткой становится участником проекта |
| `PATCH assignments/<id>` | `date_from`, `date_to` (присланный `null` — бессрочно) — снять сотрудника датой |
| `DELETE assignments/<id>` | Только не начавшееся назначение (иначе 409 `E-PRJ-05`) |
| `GET employees?q=` | До 20 действующих сотрудников компании `[{id, full_name, position_title}]` — держателю `project.structure` или руководителю хоть одного проекта, иначе 403; кадровых прав не требует |

---

## `apps.notifications` — `/api/notifications/v1`

Центр уведомлений платформы (`public`). Все ручки — самообслуживание
(`self` в `apps/access/self_service.py`): получатель всегда
`request.token.user_id`, параметра «чьи» нет; чужое уведомление — 404. Лента
на поддомене компании — уведомления этой компании плюс общие.

| Метод и путь | Что делает |
|---|---|
| `GET notifications` (`?limit=`, ≤200) | Последние уведомления |
| `GET notifications/history` (`?page=&limit=&status=all\|unread\|read&target_type=`) | Страница истории + `unread_total` |
| `POST notifications/<id>/read`, `…/unread`, `POST notifications/read-all` | Прочтение, 204 |
| `DELETE notifications/<id>/delete` | Удалить своё, 204 |
| `GET` / `PATCH prefs` | Каналы `bell/email/telegram` + `telegram_linked` + `telegram_available` (бот настроен) + `telegram_groups` (`[{key, label, enabled}]` в порядке разделов; `PATCH {telegram_groups: {ключ: bool}}` правит только переданные, неизвестный раздел — 422 `E-NTF-04`); колокольчик выключить нельзя (это лента всех уведомлений портала) — 422 `E-NTF-01`; Telegram без привязанного чата — 422 `E-NTF-02`. Вебхук бота регистрирует `manage.py notifications_telegram_webhook --set`/`--delete`/`--info` (ранбук `docs/deploy/telegram-bot-runbook.md`) |
| `DELETE telegram/link` | Отвязка с портала: чат стирается, Telegram выключается, в чат уходит прощание (best-effort); ответ — как `GET prefs` |
| `POST telegram/link` | Ссылка на бота с одноразовым кодом (15 мин); бот не настроен (нет токена, имени или секрета вебхука) — 503 `E-NTF-03` |
| `POST telegram/webhook` | Вебхук бота, `auth=None`; без верного `X-Telegram-Bot-Api-Secret-Token` — 403; ответ бота (`/start <код>`, `/stop`, справка) уходит телом ответа вебхука `{method: sendMessage, chat_id, text}`, иначе `{ok: true}`; привязка — только в личном чате, чат переходит к последнему привязавшему, Telegram включается автоматически |

---

## `apps.refdata` — `/api/refdata/v1`

Общие справочники модуля БЗО: одна копия на группу в схеме `public` (D-03).
Чтение — `module="refdata", level="read"`; запись — `level="write"` **и**
поддомен управляющей компании (компания вида «холдинг»), иначе 403
`{"code": "E-REF-01"}`. Удаления нет: `DELETE` → 405, запись уходит в архив
`PATCH {"is_active": false}` и остаётся в старых документах. Повтор кода —
422 `E-REF-02`. Родительская статья (`parent_id` в `POST articles`) — только
из той же группы, что и новая статья; чужая группа или несуществующий
родитель — 422 `E-REF-05` с `fields[0].field = "parent_id"` (группу и
родителя после создания `PATCH` не меняет). Группа проверяется раньше
родителя: `group_id` не UUID или несуществующей группы — 422 `E-VAL-01`
«Группа статей не найдена…» с `fields[0].field = "group_id"`; группа в архиве —
тот же 422 `E-VAL-01` на `group_id` «Группа статей „…“ в архиве — выберите
действующую.».

| Коллекция | Методы | Запись |
|---|---|---|
| `countries`, `currencies`, `uoms`, `article-groups`, `articles` | `GET` (`?active=1` — без архива), `POST` | `PATCH <коллекция>/<id>` |
| `rates` (курс к KZT на дату) | `GET`, `POST` (ручной ввод ФД, `source=manual`) | — |
| `vat` (ставка страны на период), `mrp` (МРП с даты) | `GET`, `POST` | — |

Каждая строка списка несёт `can_edit` — вычисляется один раз на запрос
(`services/editing.can_edit`, поддомен управляющей компании) и проставляется
всем строкам одним и тем же значением, а не гейтом на каждую (`views.py`,
`_listing_can_edit`); ответ `PATCH` несёт `can_edit: true` — раз правка
прошла гейт записи, значит запрос уже с поддомена управляющей компании.

Курсы НБРК грузит Celery-beat `refdata.load_nbrk_rates` (10:30 Asia/Almaty);
ручной курс на ту же дату загрузка не перезаписывает. Соседи читают значения
только через `apps.refdata.interface`: `vat_rate`, `mrp`, `contract_threshold`
(= 1000 × МРП), `exchange_rate` (KZT → 1), `article_brief`, `article_groups`,
`uom_brief`, `country_brief`, `can_edit`.

### Производственный календарь РК (A7.1, D-S7-1)

Общий справочник группы вместо `tasks.ProductionDay` в схемах компаний:
базовый календарь считает `apps/core/kz_holidays.py`, строки `refdata.ProductionDay` —
ручные переопределения поверх него.

| Ручка | Доступ | Описание |
|---|---|---|
| `GET production-calendar/?date__gte=&date__lte=` | любой вошедший сотрудник (самообслуживание `open`, `access/self_service.py`) | `[{date, day_type, working_days_since_epoch, note, can_edit}]` (`can_edit` — узел `edit` и управляющая компания, по нему фронт показывает кнопку правки дня); окно по умолчанию — «месяц плюс 31 день», больше 370 дней или перевёрнутое — 400, мусорная дата — 422 |
| `PATCH production-calendar/<YYYY-MM-DD>/` `{day_type, note?}` | `api_view(module="refdata", level="write")` **и** узел `refdata.production_calendar` строго `edit` **и** управляющая компания | `day_type`: `working`/`weekend`/`holiday`/`short`; пересчитывает счётчик года; иначе 403 (`E-REF-03` — не управляющая компания или нет узла) |

Узел `refdata.production_calendar` не наследует глубину от `refdata`
(`EXPLICIT_ONLY`): явная строка `edit` — у `bpp-od`, `hr-senior`, `hr-lead`
(`access/0022`), у прочих системных ролей пустая; у модульной `platform-admin` строки узла нет (только модульные строки) — правки нет (узел explicit-only); роль с `refdata:admin` без
строки узла править не может. `hr-senior`/`hr-lead` получают уровень `refdata:write` (чтение справочников и гейт записи), но правят только календарь: запись в остальные справочники требует прав на их узлы. Расчёты рабочих дней для соседей —
`refdata.interface`: `day_type`, `is_working_day`, `working_days_between`,
`days_between`, `add_working_days`, `production_days`, а для расчётов оплаты (D-S7-7) — `is_bank_day`, `add_bank_days`, `bank_days_before`. Разница в счёте: `add_working_days` считает день начала (1 рабочий день от понедельника — понедельник), `add_bank_days` — нет (1 банковский день от пятницы — понедельник). Перенос строк из схем
компаний — `manage.py refdata_import_production_days [--dry-run]`.

---

## `apps.bpp` — `/api/bpp/v1` (модуль БЗО)

Тенантная аппка. Каждая ручка — `api_view(module="bpp", level=…)`: `read` на
чтение, `write` на запись; права тоньше уровня — узлы `bpp.*` (роли `bpp-*`,
`access/0014`), принадлежность и статус проверяют сервисы. Ошибки — конверт
D-28 `{detail, code, fields}`: `detail` — текст ТЗ §26.1, `code` — `E-…` из
каталога ТЗ и плана этапа 2 (`docs/plans/2026-09-28-bpp-stage2-executor-b.md`). Переход статуса не из таблиц ТЗ §15 — 409 `E-STS-01` «Нельзя {действие} {документ} в статусе „{статус}“». Записывающие
ручки принимают `Idempotency-Key` (повтор отдаёт первый ответ с
`Idempotent-Replay: true`) и `version` записи в теле (устарела — 409
`E-CON-01`). Чужой документ — 404, как несуществующий.

**Бюджет** — подмодуль `bpp_budget` (ТЗ §06, задача B2.1). Утверждает и
корректирует ФД сам, без маршрута (D-07): узел `bpp.budgets.approve`.

| Метод и путь | Что делает |
|---|---|
| `GET budgets` (`?status=&project_id=&page=&page_size=`) | Реестр L-01 с итогами (лимит / задействовано / `paid_fact` — оплачено факт / доступно) по видимым строкам; `?format=xlsx` — выгрузка (с колонкой «Оплачено факт») |
| `POST budgets` | Создать черновик (версия 1); второй бюджет проекта — 422 `E-BUD-03` со ссылкой в `fields[0].existing_id`, дубль статьи — `E-BUD-04` с номером строки |
| `GET` / `PATCH` / `DELETE budgets/<id>` | Карточка F-01 (строки, итоги по группам, открытая корректировка, `allowed_actions`) / правка черновика / удаление черновика (`?version=`). `paid_fact` — «Оплачено факт» (CALC-007: Σ действующих сопоставлений выписки по счетам статьи, `bank.recon.paid_fact_by_article`) у строк, в итогах и по группам: `null` до первого утверждения (как `committed` строк) и при выключенном у компании `bpp_bank` |
| `POST budgets/<id>/approve` | Утвердить: ≥ 1 строки и Σ > 0, иначе 422 `E-BUD-08`. СН компании и ПМ проекта получают уведомление «Бюджет проекта … утверждён» (ТЗ §16.2 п.1; получатели — `access.holders_of` + участники проекта, только члены компании); утверждённая корректировка — «…лимиты статей обновлены» |
| `POST` / `PATCH budgets/<id>/correction` | Начать корректировку (черновик версии N+1) / сохранить её строки; строку с «Задействовано» > 0 удалить нельзя — 422 `E-BUD-09` |
| `POST budgets/<id>/correction/approve` (`comment` ≥ 10, иначе `BR-060`) | Утвердить: лимит ниже задействованного — 422 `E-BUD-05` с суммой; проверка под блокировкой строк |
| `POST budgets/<id>/correction/cancel` | Удалить черновик версии |
| `POST budgets/<id>/close`, `…/reopen` (`comment` ≥ 10) | Закрыть (заявки на согласовании — 409 `E-BUD-06`) / открыть повторно |
| `GET budgets/<id>/versions`, `…/versions/<n>` | Версии и снимок версии N |
| `GET budgets/lines?project_id=&role=sn\|pm` | GetBudgetLines: статьи бюджета проекта в группе роли, с остатком |
| `GET budgets/balance?project_id=&article_id=&exclude_request_id=` | GetBudgetBalance `{limit, committed, available, as_of}` по действующей версии |

**Заявка на закупку и план закупок** — подмодуль `bpp_requests` (ТЗ §07, §08,
задачи B2.2, B2.3). Согласование «ТД → ОД» — движок `signoff`, тип
`bpp.purchase_request` (маршрут заводит `manage.py bpp_configure_routes`),
решения — ручки `signoff`.

| Метод и путь | Что делает |
|---|---|
| `GET requests` (`?status=&project_id=&article_id=&author_id=&created_from=&created_to=&search=&awaiting_me=1`) | Реестр L-02: СН и ПМ — свои и те, что ждут их решения; держатели `bpp.requests.all` (ТД, ОД, ФД, ГД, АДМ) — все. Колонка `current_holders` («Сейчас у»); `?format=xlsx` — выгрузка |
| `POST requests` | Черновик: номер `ЗЗ-ГГГГ-NNNNNN` сразу; обязателен только проект. Нет утверждённого бюджета — 422 `E-BUD-02`, статья чужой группы — 403 `E-REQ-04` (AC-002), проект не из участий ПМ — 403 `E-REQ-05`, > 200 позиций — 422 `E-REQ-06`, статьи нет в бюджете — 422 `E-BUD-07` |
| `GET` / `PATCH` / `DELETE requests/<id>` | Карточка F-02 (блок «Бюджет» с «Остатком после заявки», `rework_comment`, `current_holders`, `allowed_actions`) / правка автором в черновике и на доработке / удаление черновика |
| `POST requests/<id>/submit` | Отправить: обязательные поля — 422 `E-REQ-01`; остаток под блокировкой строки бюджета — 422 `E-BUD-01` с суммой превышения; маршрута нет — 409 `E-SGN-01` |
| `POST requests/<id>/withdraw` | Отозвать до первого решения, иначе 409 `E-STS-01` |
| `POST requests/<id>/cancel`, `…/close-remainder` (`comment` ≥ 10, иначе `BR-060`) | Отменить (автор — черновик и доработку, ФД — утверждённую) / закрыть остаток; резерв снимается |
| `POST requests/<id>/copy` | Новый черновик с той же шапкой и позициями |
| `GET requests/<id>/execution` | Блок «Исполнение» по позициям |
| `GET requests/<id>/print` | Печатная форма заявки в PDF (`inline`): реквизиты, позиции, итог и «Лист согласования» — решения последнего процесса, ждущие задачи не печатаются. Чужая заявка — 404 |
| `GET plan` (`?role=&project_id=&article_id=&name=&search=&purchase_type=&need_from=&need_to=&overdue=1&sort=&page=&page_size=`) | План закупок: позиции утверждённых заявок пользователя в роли `role` с остатком > 0; держатель `bpp.plan.all` (ФД) — все, `read_only`; `?format=xlsx` — выгрузка |
| `POST plan/validate` (`{item_ids, target: contract\|invoice, role?}`) | Проверка выбора: разные проект или статья — 422 `E-PLN-01`, остаток 0 — `E-PLN-02`, позиции не в плане — 409 `E-PLN-03`; ответ — заготовка мастера F-03 |
| `POST plan/reassign` (`{item_ids, to_user_id}`) | Переназначить исполнителя позиций — АДМ (`bpp.plan.reassign` edit) |

**Подотчётные средства** — подмодуль `bpp_accountable` (задача B4.1, логика
`contracts`). Источник — статья бюджета проекта; сумма занимает бюджет с
отправки на согласование и дальше, включая закрытую заявку. Согласование
заявки и авансовых отчётов — движок `signoff` (типы
`bpp.accountable_funds_request`, `bpp.advance_report`, маршрут настраивает
администратор).

| Метод и путь | Что делает |
|---|---|
| `GET` / `POST accountable` (`?status=&project_id=&article_id=&date_from=&date_to=&search=&awaiting_me=1&page=&page_size=`) | Реестр — конверт реестров модуля `{items, total, page, page_size, totals: {amount}}`: свои заявки и ждущие вашего решения; ФД и бухгалтер — все. Строка — подотчётное лицо, проект, статья, цель, сумма, «Подтверждено отчётами», «Сейчас у»; поиск — по номеру и цели; `?format=xlsx` — выгрузка / заявка `ПО-ГГГГ-NNNNNN` на себя; превышение остатка — 422 `E-BUD-01` |
| `GET` / `PATCH` / `DELETE accountable/<id>` | Карточка (проект, подотчётное лицо, выдача, остаток, отчёты с файлами и `can_submit`, «Сейчас у», `allowed_actions`: `save`/`submit`/`delete` — автору в черновике, `mark_paid` — бухгалтеру, `add_report` — автору, пока заявка ждёт отчётов) / правка и удаление черновика |
| `POST accountable/<id>/submit` | Отправить: остаток под блокировкой строки бюджета |
| `POST accountable/<id>/mark-paid` | Бухгалтер выдал деньги (`bpp.accountable.payment`) — заявка ждёт отчётов |
| `POST accountable/<id>/reports` (multipart `expense_name`, `amount`, `file`) | Авансовый отчёт; сверх остатка — 422 `E-ACN-01` |
| `POST accountable/reports/<id>/submit`, `GET …/file-link` | Отправить отчёт на согласование / ссылка на файл |

Одобренные отчёты, покрывшие сумму, закрывают заявку.

**Договор** — подмодуль `bpp_agreements` (ТЗ §09, §15.3, задача B3.1). Согласование
«ФД → ТД → ОД → ГД» — движок `signoff`, тип `bpp.agreement`; допсоглашение —
тот же тип в области `supplementary` (этап ФД только при `amount_delta > 0`,
без изменения суммы — сразу в силе, флаг `skip_unmatched_groups`). Маршруты
заводит `manage.py bpp_configure_routes`. Узлы: создание — `bpp.agreements`
`create` (СН, ПМ), «Исполнен» и расторжение — `bpp.agreements.terminate` (ФД).
Позиции закрытого договора «На согласовании»/«Действует» занимают бюджет
(CALC-002), открытый — нет (D-09); допсоглашение занимает свой прирост на
уровне статьи.

| Метод и путь | Что делает |
|---|---|
| `GET agreements` (`?status=&project_id=&article_id=&counterparty_id=&date_from=&date_to=&search=&awaiting_me=1`) | Реестр L-05: СН и ПМ — свои, договоры своих проектов и групп статей и ждущие их решения; ФД, ТД, ОД, ГД, БУХ, АДМ — все. Колонки «Остаток по договору» (CALC-009) и «Сейчас у»; `?format=xlsx` — выгрузка |
| `POST agreements` (`{item_ids, role?}`) | Черновик из плана (мастер F-03): номер `ДГ-ГГГГ-NNNNNN`; проект, статья, тип — из заявки; количество — остаток позиции, сумма — Σ плановых остатков. Выбор проверяет `plan/validate` (E-PLN-01…03) |
| `GET` / `PATCH` / `DELETE agreements/<id>` | Карточка F-04 (контрагент, НДС, позиции с остатком, блок «Бюджет» с превышением над планом, допсоглашения, `effective_amount`, `remaining`, `allowed_actions` — у действующего основного договора и права `bpp.invoices:create` в нём `create_invoice`: `POST invoices {agreement_id}`) / правка автором в черновике и на доработке / удаление черновика. `PATCH` пересчитывает НДС (CALC-008): ставка страны контрагента на дату договора из справочника, нет — 16% и `vat_warning` (D-14); `vat_rate` — ручная ставка (`vat_source: manual`, в журнале), `null` — вернуть справочную. Заблокированный или архивный контрагент — 422 `E-CTR-01`; количество больше остатка позиции — 409 `BR-042` |
| `POST agreements/<id>/submit` (`{version, counterparty_confirmed}`) | Отправить: обязательные поля — 422 `E-AGR-01`; не приложен скан договора (панель `/api/files/v1/bpp.agreement/<id>/files/`, тип `agreement`) — 422 `E-FIL-04`; контрагент — `E-CTR-01`; непроверенный без подтверждения — 422 `E-CTR-05` (подтверждение — в журнал, метку не ставит, D-20); дубль «контрагент + номер + дата» — 422 `BR-032` с `existing_id`; остаток позиций — 409 `BR-042`; Σ позиций ≠ сумме — 422 `BR-033`; под блокировкой строки бюджета превышение над планом > доступного остатка — 422 `BR-034`; маршрута нет — 409 `E-SGN-01` |
| `POST agreements/<id>/withdraw` | Отозвать до первого решения, иначе 409 `E-STS-01` |
| `POST agreements/<id>/fulfil`, `…/terminate` (`comment` ≥ 10, иначе `BR-060`) | «Исполнен» (нет неоплаченных счетов) / «Расторгнут» — ФД; неосвоенные позиции возвращаются в план, резерв снимается (Q-D02) |
| `POST agreements/<id>/supplement` | Допсоглашение к действующему договору: реквизиты родителя, сумма — прирост (0 — без изменения суммы), свой маршрут; утверждённое продлевает срок родителя и прибавляет сумму |
| `GET agreements/<id>/execution` | Блок «Исполнение»: счета по договору (с B3.2), `effective_amount`, `remaining` |
| `GET agreements/search?project_id=&article_id=&q=` | Договоры для счёта (BR-046, AC-007): только «Действует», тот же проект и статья, срок не истёк, у закрытого остаток > 0 |

**Счёт на оплату** — подмодуль `bpp_invoices` (ТЗ §10, §15.4, задача B3.2). Один
счёт на оба основания — «без договора» и «по договору» (D-11). Решение ФД —
одноэтапный маршрут `signoff` типа `bpp.invoice` (D-12) с требованием
`bpp:budget`: «Согласовать» из общего инбокса проходит ту же проверку бюджета,
что «Оплатить». Статусы: `draft` → `under_review` → `to_pay` / `not_payable` /
`returned` → `partially_paid` → `paid` → `awaiting_docs` → `docs_provided` →
`closed`; кроме того `cancelled` и `replaced`. Закрывающие документы — только
после оплаты (D-13). Строки счетов от «На рассмотрении ФД» (кроме отменённых,
«Не к оплате» и возвращённых) занимают бюджет (CALC-002). Узлы: создание —
`bpp.invoices` `create` (СН, ПМ); решение ФД — `bpp.invoices.decision`;
оплата и документы БУХ — `bpp.invoices.payment`; вложение закрывающих —
`bpp.invoices.closing_docs`.

| Метод и путь | Что делает |
|---|---|
| `GET invoices` (`?tab=all\|fd\|to_pay\|awaiting_docs\|docs_provided\|bank_unconfirmed\|bank_mismatch&status=&project_id=&article_id=&counterparty_id=&basis=&agreement_id=&date_from=&date_to=&search=&author_id=&recon_status=&bank_date_from=&bank_date_to=&bank_wait_days=`) | Реестр L-06 с вкладками §10.5: СН и ПМ — свои и ждущие их решения; ФД, БУХ, ТД, ОД, ГД, АДМ — все. `totals` — Σ в KZT и Σ оплачено по банку; у строки — `possible_split` (D-17), `counterparty_blocked`, `overdue`, `days_waiting_docs`, «Сейчас у»; `?format=xlsx` — выгрузка. Для ссылок дашборда D-01 (D-S4-8): `author_id` — автор счёта (целое, иначе 422 `E-VAL-01`); `recon_status` — статус сверки `no_data\|partial\|full\|overpaid`, повторяемый (другое значение — 422 `E-VAL-01` на поле `recon_status`); `bank_date_from`/`bank_date_to` — есть действующее сопоставление строки выписки с датой платежа в периоде (ГГГГ-ММ-ДД, иначе 422); `bank_wait_days=N` — последняя неотменённая отметка оплаты БУХ (по дате оплаты) старше N банковских дней (D-S7-7: Пн–Пт без праздников РК, но с днём переноса праздника с субботы — 24.03.2026 банковский, 25.03.2026 нет) |
| `POST invoices` (`{item_ids}` из плана или `{agreement_id, item_ids?}` из договора) | Черновик `СЧ-ГГГГ-NNNNNN`: срок оплаты — дата + 5 банковских дней (D-S7-7; старые счета не пересчитываются); по договору контрагент, валюта, НДС и тип — из договора |
| `GET` / `PATCH` / `DELETE invoices/<id>` | Карточка F-05 (порог 1000 МРП и `over_threshold`, курс и сумма в KZT, остаток договора, отметки оплаты, `possible_split`, `initiator_role` — роль, от которой оформлен счёт: с ней экран создаёт договор «по этим позициям», `allowed_actions`) / правка автором в черновике и после возврата (`basis: "no_contract"` очищает договор; `rate` — фактический курс, `null` — НБРК; `vat_rate` — ручная ставка) / удаление черновика |
| `POST invoices/<id>/submit` (`{version, counterparty_confirmed}`) | «Отправить ФД»: обязательные поля — 422 `E-INV-05`; не приложен файл счёта (панель `/api/files/v1/bpp.invoice/<id>/files/`, тип `invoice`) — 422 `E-FIL-04`; без договора — порог 1000 МРП в KZT на дату счёта (422 `E-INV-01`, текст ТЗ); по договору — договор действует и тот же проект и статья (`BR-046`, расторгнутый — текст §26.2), срок (`BR-036`), остаток закрытого договора (422 `E-INV-02`); дубль — 422 `E-INV-03` со ссылкой; количество — 409 `BR-042`; Σ строк = сумме — 422 `BR-044`; под блокировкой строки бюджета сверхплановая часть ≤ остатка статьи — 422 `BR-043`; нет курса — 422 `E-REF-05` |
| `POST invoices/<id>/cancel` (`comment` ≥ 10) | Отменить: автор — до решения ФД, ФД — до первой отметки оплаты. Счёт, по которому сверка выписки уже держит оплату (`paid_bank_amount > 0` — действующие сопоставления), не отменяется — 409 `E-STATE-01` «сначала отмените сопоставление строки выписки» (как отмена отметки оплаты); `cancel` тогда нет в `allowed_actions` |
| `POST invoices/<id>/decision` (`{decision: pay\|not_payable\|return, planned_pay_date?, comment}`) | Решение ФД: «Оплатить» — повторная проверка бюджета «на текущий момент» под блокировкой (422 `E-BUD-01`) и плановая дата (по умолчанию — срок оплаты); «Не оплачивать» и «Вернуть» — комментарий ≥ 10 (`BR-060`) |
| `POST invoices/batch-decision` (`{invoice_ids, decision: pay\|not_payable, comment?}`) | Массово: каждый счёт отдельно, ответ `{ok: [id], failed: [{id, reason}]}` (§10.5) |
| `POST invoices/<id>/select-alternative` (`{offer_id, comment, version?}`) | «Выбрать» альтернативу (B5.1, SelectAlternativeOffer ТЗ §26): ФД — держатель решения по этому счёту (`bpp.alternatives.select`; не своей задаче — 403 `E-ACC-01`), счёт «На рассмотрении ФД», комментарий ≥ 10 (`BR-060`); АП дороже исходной части больше свободного остатка статьи — 422 `BR-093` текстом ТЗ. Одной транзакцией: (1) АП «Выбрано», прочие «Не выбрано»; (2) решение ФД отзывается, счёт «Заменён альтернативой»; (3) черновик нового документа на автора заявки (D-25) — договор, если АП в KZT больше 1000 МРП (BR-094), иначе счёт без договора; контрагент, позиции и цены — из АП, КП — файлом `alternative_offer`; у частичной АП — второй черновик по остатку; (4) KPI «Предварительный». Ответ — `{invoice: карточка, result: {type, id, number}, remainder: … \| null, kpi_id}`; повторный выбор — 409/422 (BR-096). Кнопка — `select_alternative` в `allowed_actions`. Карточки счёта и договора отдают `alternative: {basis, replaced_by}` — основание нового документа и чем заменён исходный. При отправке нового документа сумма в KZT отличается от АП не больше чем на 5 %, иначе 422 `E-VAL-01` на `amount` (§12.4 п.5). **Договор** выбирают голосованием: карточка процесса signoff отдаёт `options`, решает голос ГД (`signoff.final_option`); у нового договора по такой АП этап ГД предсогласован (D-26); голос за АП, на которую не хватает остатка статьи, — 422 |
| `POST invoices/<id>/payments` (`{pay_date, amount, pp_number?, rate?}`) | «Оплачено» — БУХ: сумма ≤ неоплаченного остатка (422 `BR-052`); частично — «Оплачено частично», полностью — «Оплачено» |
| `POST invoices/<id>/payments/<mark_id>/cancel` (`comment` ≥ 10) | Отменить отметку — БУХ или ФД, пока банк не подтвердил (`paid_bank_amount` = 0, иначе 409) |
| `POST invoices/<id>/request-docs` (`{avr, waybill, vat_invoice, comment}`), `…/submit-docs`, `…/accept-docs`, `…/return-docs` (`comment` ≥ 10) | Закрывающие документы после оплаты (D-13): запрос БУХ (без флажков — по типу: ТМЦ → накладная, услуги → АВР) → «Ждёт закрывающих» → автор (или ФД от его имени) вложил файлы запрошенных типов на панели (`act` — АВР, `waybill` — накладная, `vat_invoice` — счёт-фактура) → «Документы предоставлены» (нет файла запрошенного типа — 422 `E-INV-04`) → принять («Закрыт») / вернуть |
| `GET invoices/threshold?date=` | GetMrpThreshold: 1000 × МРП на дату |
| `GET invoices/export-queue` | Очередь к оплате в xlsx — БУХ: номер, контрагент, БИН, IBAN, сумма к оплате, плановая дата, назначение платежа «Оплата по счёту № … от …, СЧ-…» |

Для соседних аппок (`bpp.interface`): `find_by_number(number)` — счёт по
`СЧ-ГГГГ-NNNNNN` для сверки выписки (A4.2); `closing_docs_pending_for_user
(user_id)` — счета автора в «Ждёт закрывающих» для ежедневной сводки (A3.2).
Для привлечений `tasks` (хвост этапа 6, M-5): `agreement_brief(ids)` — `{id: {id, number, status, counterparty_id, is_annex}}` батчем и ничего больше (допсоглашение к привлечению не привязывается — 422); `search_agreements(query, *, partner_key, token, company, limit=20)` — договоры контрагента в статусах «Действует»/«Исполнен» с учётом прав `token` на договоры (как реестр; нет права или выключен подмодуль `bpp_agreements` — `[]`); `visible_agreement_brief(ids, *, token, company)` — `agreement_brief` только по видимым `token` договорам (привязка в `tasks`: невидимый — как несуществующий, 422). `agreement_brief` при выключенном `bpp_agreements` — `ServiceDisabled`. Для партнёров `tasks` (A6.1): `counterparty_brief(ids)` — `{id: {id, name,
short_name, reg_number, country_code, status, contact_person, phone, email,
legal_address}}` батчем (неизвестные и невозможные ключи пропускаются) и
`search_counterparties(query, *, limit=20)` — те же карточки, только
«Активен», по наименованию или номеру; `migrated_targets(source_type, ids)`
— куда перенесены записи `contracts` (B6.1; у контрагентов `source_type =
"contracts.counterparty"`, цель `bpp.counterparty`).

**Контрагенты** — ядро модуля, без своего рубильника (ТЗ §18, L-08, D-20,
задача A2.3). Без согласования; уникальна пара (страна, рег. номер), номер
хранится без пробелов и дефисов. Казахстан и тип ЮЛ/ИП/ФЛ — БИН/ИИН с
контрольным разрядом, нерезидент — свободный номер до 30 символов. Узлы:
чтение — `bpp.counterparties` view; создание — `create` (ФД, БУХ, СН, ПМ);
правка карточки и счетов — `edit` (ФД, БУХ); блокировка, разблокировка, архив
и метка — `bpp.counterparties.block` edit (ФД). Записывающие ручки
идемпотентны, правка сверяет `version` (409 `E-CON-01`); неверный UUID в
адресе — 404. Карточка несёт `is_verified`, `verified_threshold`,
`bank_accounts` и `allowed_actions`.

| Метод и путь | Что делает |
|---|---|
| `GET counterparties` (`?q=&country=&status=&sort=&page=&page_size=`) | Реестр L-08 `{items, total, page, page_size}`: поиск по наименованию и номеру, фильтры (повторяемые), `page_size` 25/50/100, по умолчанию 50; тот же адрес с `?format=xlsx` (без пагинации) — выгрузка реестра в xlsx, см. «Экспорт реестров в xlsx» ниже |
| `POST counterparties` | Создать; неверный номер — 422 `E-CTR-03`, дубль — 422 `E-CTR-02` с `fields[0].existing_id` (и при одновременной вставке), страны нет в справочнике — 422 `E-REF-04` |
| `GET` / `PATCH counterparties/<id>` | Карточка / правка (`{version, …поля}`); архивного — 409 `E-STATE-01` |
| `POST counterparties/<id>/block` (`{version, reason}`) | Заблокировать; причина короче 10 — 422 `BR-060` |
| `POST counterparties/<id>/unblock`, `…/archive` (`{version}`) | Разблокировать / в архив (soft delete) |
| `POST counterparties/<id>/verified` (`{version, verified: true\|false\|null}`) | Метка «Проверенный» вручную; `null` — вернуть решение порогу (`ModuleSetting` `counterparty_verified_threshold`, по умолчанию 3 удачных документа) |
| `GET` / `POST counterparties/<id>/accounts` | Банковские счета / добавить (`{iban, bic, bank_name, currency, is_primary}`); IBAN — KZ + 18 знаков, mod 97, БИК — 8 или 11 знаков, иначе 422 `E-CTR-04`; первый счёт — основной |
| `PATCH counterparties/accounts/<account_id>` | Правка счёта; `is_active: false` — архив |

Договорам и счетам (B, этап 3) — `services/counterparties/lookup.py`:
`brief(ids)`, `assert_usable(id)` (заблокированный — `E-CTR-01` дословно
ТЗ §26.1, архивный — свой текст), `needs_confirmation(id)` (окно
подтверждения у непроверенного), `record_success(id)` (+1 удачный документ).

**Счета организации и шаблоны выписок** — подмодуль `bpp_bank` (ТЗ §11.1,
§18, задача A3.1). Справочник АДМ: чтение — `bpp.bank` view (ФД, БУХ) или
`bpp.settings` view (ФД, АДМ), создание и правка — `bpp.settings` edit
(АДМ), иначе 403 `E-ACC-01`. Удаления нет — архив `is_active: false`, из
архива — `is_active: true`. Записывающие ручки идемпотентны, правка сверяет
`version` (409 `E-CON-01`); неверный UUID в адресе — 404. Шаблон описывает
чтение Excel/CSV банка: `columns` — «поле выписки → текст заголовка
колонки», поля `date`, `doc_number`, `amount` (или `debit` + `credit` при
`amount_mode: split`), `currency`, `payer_account`, `recipient_name`,
`recipient_bin`, `recipient_iban`, `purpose`; обязательны дата, номер,
сумма и назначение. Шаблону 1С колонки не нужны — поля задаёт стандарт
1CClientBankExchange.

| Метод и путь | Что делает |
|---|---|
| `GET bank/accounts` (`?active=1`) | Счета организации `[{id, iban, bank_name, bic, currency, template: {id, name, format}, is_active, version, …}]`; `?active=1` — без архивных (список формы загрузки выписки) |
| `POST bank/accounts` (`{iban, bic, bank_name, currency, template_id}`) | Завести счёт; IBAN — KZ + 18 знаков, mod 97, БИК — 8 или 11 знаков, иначе 422 `E-CTR-04` (та же проверка, что у счетов контрагентов); IBAN уже заведён (и в архиве тоже) — 422 `E-BNK-01` с `fields[0].existing_id`, в том числе при одновременной вставке; шаблон не найден или в архиве — 422 `E-VAL-01` |
| `GET` / `PATCH bank/accounts/<id>` | Карточка / правка (`{version, …поля, is_active}`); IBAN счёта, по которому уже загружали выписки, не меняется — 409 `E-STATE-01` |
| `GET bank/templates` (`?active=1`) | Шаблоны `[{id, name, format: onec\|xlsx\|csv, encoding, delimiter, date_format, columns, amount_mode: signed\|split, is_active, active_accounts, version, …}]` |
| `POST bank/templates` (`{name, format, columns, amount_mode?, encoding?, delimiter?, date_format?}`) | Завести шаблон; кодировка по умолчанию — `cp1251` для 1С и CSV, `utf-8` для xlsx; `date_format` — маска «ДД.ММ.ГГГГ»; неизвестное поле, повтор заголовка, нет обязательной колонки — 422 `E-VAL-01` |
| `GET` / `PATCH bank/templates/<id>` | Карточка / правка; архив шаблона действующего счёта — 409 `E-STATE-01` |
| `POST bank/templates/<id>/preview` (multipart `file`, до 20 МБ) | Предпросмотр образца по шаблону, ничего не сохраняет: `{header_row, columns: [{field, label, header, index}], rows: [первые 20 строк: row_no, date, doc_number, amount (строка Decimal, по модулю), direction: debit\|credit, …], errors: ["Строка N: не распознана дата „31.02.2026“", …]}`. Колонки ищутся по заголовку (регистр и пробелы не важны, лишние колонки не мешают) в первых 30 строках; нет обязательной — 422 `E-IMP-02` с её названием; расширение не того формата или файл не читается — 422 `E-IMP-01`; шаблон 1С — 422 `E-VAL-01` (предпросмотр только для Excel и CSV). Чтение — как у справочника |

**Загрузка выписки** — тот же подмодуль `bpp_bank` (ТЗ §11.2, §11.3 п.1–3,
§15.5, BR-075, L-07; этап 3 A, задача 3 — A4.1). Загружает `bpp.bank` edit
(ФД), реестр, карточку и строки видит `bpp.bank` view (ФД, БУХ), иначе 403
`E-ACC-01`. Разбор — в фоне (Celery `apps.bpp.tasks_bank.run_bank_import`,
`@company_task`): экран опрашивает карточку, пока `status: processing`.
Загружаются только списания со счёта организации (поступления и платежи
другого плательщика считаются в `rows_total`, но строк не дают). Дубль
(BR-075) — «счёт организации + дата + № документа + сумма + БИН
получателя»: повторная загрузка той же выписки (и одновременная — тоже) не
создаёт второй строки, а считает её в `duplicates` («Пропущено дублей: N»).
Сразу за разбором, в той же задаче, идёт автосверка со счетами (этап 4,
A4.2; ТЗ §11.3 пп.4–8): номер `СЧ-ГГГГ-NNNNNN` ищется в назначении платежа
(регистр, латинские `C`/`X`, пробелы и дефисы внутри номера не мешают).
Один номер — сопоставление на всю сумму строки (`matched`); на проверку
(`needs_review`, сопоставление `review` в «Оплачено по банку» счёта не
входит) — если БИН получателя ≠ БИН контрагента счёта (`bin_mismatch`),
счёт не в «К оплате»/«Оплачено» с любым шагом закрывающих
(`invoice_status`) или валюта платежа ≠ валюте счёта
(`currency_mismatch`). Несколько номеров — сумма раскладывается по
неоплаченным остаткам счетов в порядке номеров в назначении; делится
неоднозначно или часть номеров не найдена — вся строка на проверку
(`several_numbers`), переплата не раскладывается (`unallocated`). Нет
номера, счёт не найден или все счета строки уже оплачены — `unmatched`.
После автосверки загрузка — `reconciled` («Сверена»); упавшая автосверка
оставляет её `loaded` со всеми строками. У счёта сверка пересчитывает
`paid_bank_amount` (Σ действующих сопоставлений) и `recon_status`
(CALC-010: `no_data`/`partial`/`full`/`overpaid`), изменение — в журнале
счёта (`updated`). Повторная загрузка той же выписки ничего не удваивает:
строки — дубли, а автосверка берёт только строки «Не сопоставлена» без
единого сопоставления — уже сопоставленные, исключённые и те, чьё
сопоставление ФД отменил, она не трогает (решение ФД важнее номера в
назначении; такие строки дальше — только вручную).
Файл выписки — в `apps.files`
(владелец `bpp.bank_import`, тип `bank_statement`: TXT/XLSX/CSV до 20 МБ),
после загрузки не меняется.

| Метод и путь | Что делает |
|---|---|
| `POST bank/imports` (multipart: `account_id`, `file`, `period_from?`, `period_to?` — ГГГГ-ММ-ДД, `comment?`) | Загрузить выписку. До сохранения проверяется: счёт действующий (иначе 422 `E-VAL-01`, поле `account_id`), файл до 20 МБ (413 `E-FIL-02`), расширение — формата шаблона счёта (`.txt` — 1С, `.xlsx`, `.csv`/`.txt` — CSV; иначе 422 `E-IMP-01`), у 1С — строка `1CClientBankExchange` (422 `E-IMP-01` «Файл не распознан как выписка формата 1С: нет строки „1CClientBankExchange“. Выберите другой формат или файл.») и `РасчСчет` выбранного счёта (иначе 422 `E-VAL-01`), у Excel/CSV — обязательные колонки шаблона (422 `E-IMP-02` с названием колонки), не больше 10 000 строк/документов (422 `E-IMP-03`). Период — из заголовка файла 1С (`ДатаНачала`/`ДатаКонца`), иначе из формы; «по» ≥ «с» и не позже сегодня (422 `E-VAL-01`). Ответ 201 — карточка (`status: processing`) плюс `warnings`: «Период взят из файла выписки: … Период, указанный в форме, не учтён.» (период из файла 1С заменил другой, введённый в форме) и «Период пересекается с загрузкой ВП-2026-0003 (…) этого счёта: …». Очередь фоновых задач недоступна — загрузка сразу `failed` с причиной. Идемпотентна (`Idempotency-Key`) |
| `GET bank/imports` (`?q=&account_id=&period_from=&period_to=&status=&page=&page_size=`) | Реестр L-07 `{items, total, page, page_size}` (по умолчанию 50, 25/50/100): `{id, number: "ВП-ГГГГ-0001", account: {id, iban, bank_name, currency}, bank_name, format, period_from, period_to, status: processing\|loaded\|reconciled\|failed\|cancelled, status_label, filename, comment, rows_total, debits, rows_done, duplicates, errors_count, lines, matched, needs_review, unmatched, excluded, author_id, author_name, created_at, finished_at}`, новые сверху. Фильтры: счёт (повторяемый `account_id`), период (пересечение с `period_from`…`period_to`), статус (повторяемый; неизвестный — 422); быстрый поиск `q` (понимается и `search`, как у контрагентов) — номер загрузки (`ВП-…`) или комментарий, по вхождению, без регистра. `?format=xlsx` — выгрузка той же выборки (`export.respond`: до 10 000 строк сразу, больше — фоном) |
| `GET bank/imports/<id>` | Карточка — её опрашивает экран: поля реестра плюс `errors: ["Строка 17: не распознана дата „31.02.2026“", …]` (у выписки 1С без единого поля `ПлательщикСчет`/`ПлательщикИИК` первой идёт «В выписке нет счёта плательщика — списания не определены…»), `failure` (почему вся выписка не загрузилась — статус `failed`; строки такой загрузки отменены; разбор, не закончившийся за 15 минут, периодика `bpp.bank_import_reaper` (раз в 10 минут, веером по компаниям) переводит в `failed` с причиной «Загрузка прервана — повторите загрузку…»), `progress` (0–100, `rows_done / debits`), `file` (карточка файла выписки: `id`, `filename`, `size`, …; ссылка на скачивание — панель `/api/files/v1`), `totals` — итоги сверки по вкладкам: `{matched, needs_review, unmatched, excluded: {count, amount}, unallocated}` (число действующих строк и Σ их сумм; `unallocated` — Σ частей строк, не разложенных на счета) |
| `GET bank/imports/<id>/lines` (`?tab=matched\|review\|unmatched\|excluded&match_status=&include_cancelled=&page=&page_size=`) | Строки загрузки по порядку в файле — только действующие; отменённые (строки загрузки `failed` и отменённой) — с `include_cancelled=1`. Вкладка экрана — `tab` (`review` = `needs_review`) или `match_status`; неизвестные — 422 `E-VAL-01` на своём поле; страница 25/50/100/200, по умолчанию 50: `{items: [{id, import_id, row_no, doc_date, doc_number, amount, currency, recipient_name, recipient_bin, recipient_iban, purpose, match_status: unmatched\|matched\|needs_review\|excluded, match_status_label, found_numbers, review_reason, review_reason_label (текст ТЗ §11.2), matches: [{id, invoice_id, invoice_number, invoice_url: "/bpp/invoices/<id>", invoice_status, invoice_status_label, invoice_amount, invoice_currency, paid_bank_amount («Оплачено по банку всего» счёта), recon_status, recon_status_label, amount, state: active\|review, manual, comment, review_reason, review_reason_label, confirmed_by_id, confirmed_at}], allocated, unallocated, excluded_comment, excluded_by_id, excluded_at, cancelled_at}], total, page, page_size}` |

**Ручная сверка** (ТЗ §11.2, §11.4, BR-060, BR-073; этап 4 A, задача 3 —
A4.2): `services/bank/matching.py`. Все действия — `bpp.bank` edit (ФД);
кандидаты, охват отмены и «Экспорт результата» — `bpp.bank` view (ФД, БУХ);
иначе 403 `E-ACC-01`. Каждое действие — одна транзакция с записью в журнал
загрузки (`GET history/bpp.bankimport/<id>`: `line_matched`,
`match_confirmed`, `match_cancelled`, `exclusion_cancelled`,
`line_excluded`, `cancelled`, `reconciled` — с `line_id`, `row_no`,
`doc_number`, суммой и счетами) и пересчётом статуса сверки затронутых
счетов (`paid_bank_amount`/`recon_status`, запись в журнал счёта); все
POST идемпотентны (`Idempotency-Key`: повтор отдаёт первый ответ, действие
и запись журнала — одни). Действие над строкой загрузки не «Загружена» /
«Сверена» или над отменённой строкой — 409 `E-STATE-01`; строка или
загрузка не найдена — 404 `E-NOT-FOUND`. Комментарий «Подтвердить»,
«Отменить сопоставление» и «Исключить» — не короче 10 символов, иначе 422
`BR-060` на поле `comment` («Опишите причину: комментарий не короче 10
символов.»); у ручного сопоставления и отмены загрузки — необязателен.
Ответ действия над строкой — строка в виде элемента `lines`.

| Метод и путь | Что делает |
|---|---|
| `GET bank/lines/<id>/candidates` (`?q=`) | До 5 счетов для «Сопоставить вручную»: `{items: [{id, number, status, status_label, amount, currency_code, paid_bank_amount, remainder, recon_status, recon_status_label, counterparty: {id, name, reg_number}, same_bin, ext_number, ext_date}]}`. Без `q` — контрагент с БИН получателя платежа и сумма в пределах ±10 % суммы строки (у строки без БИН — пусто); с `q` — поиск по номеру счёта (часть номера или «грязный» номер, как в назначении: `сч 2026 000123`), названию или БИН контрагента и сумме, «тот же БИН и близкая сумма» — первыми. Всегда — только счета в валюте платежа и не «Отменён» / «Не к оплате» / «Заменён альтернативой»; ближе по сумме — выше |
| `POST bank/lines/<id>/match` (`{allocations: [{invoice_id, amount?}], comment?}`) | «Сопоставить вручную» строку «Не сопоставлена» (иначе 409 `E-STATE-01`): сопоставления `manual: true` сразу действуют (`active`), строка — `matched`. У единственного счёта `amount` можно не указывать — вся строка; сумма > 0. Σ распределения больше строки — 422 `E-VAL-01` на `amount`; счёт не найден, «Отменён», «Не к оплате», «Заменён альтернативой», один счёт дважды — 422 `E-VAL-01` на `invoice_id`; счёт в другой валюте — 422 `E-VAL-01` на `invoice_id` «Валюта платежа ≠ валюте счёта» (курс для сверки ТЗ не определён). Остаток строки сверх Σ — `unallocated` |
| `POST bank/lines/<id>/confirm` (`{comment}`) | «Подтвердить сопоставление» строки «Требует проверки» (иначе 409 `E-STATE-01`): сопоставления `review` → `active` на месте (`confirmed_by_id`, `confirmed_at`, `comment`), строка — `matched`, счета пересчитываются (AC-011). Счёт стал «Отменён» / «Не к оплате» / «Заменён альтернативой» — 422 `E-VAL-01` на `invoice_id`; причина `currency_mismatch` — 422 `E-VAL-01` на `invoice_id` «Валюта платежа ≠ валюте счёта» (такую строку — «Отменить сопоставление») |
| `POST bank/lines/<id>/cancel-match` (`{comment}`) | «Отменить сопоставление» строки `matched` или `needs_review`: все её неотменённые сопоставления — `cancelled` (остаются в истории), строка — `unmatched`, счета пересчитываются; автосверка эту строку больше не возьмёт. У строки `excluded` снимает исключение. Строка `unmatched` — 409 `E-STATE-01` |
| `POST bank/lines/<id>/exclude` (`{comment}`) | «Исключить — не относится к закупкам» строку «Не сопоставлена» (иначе 409 `E-STATE-01`): строка — `excluded` (`excluded_comment`, `excluded_by_id`, `excluded_at`), вне остальных вкладок и вне показателя дашборда «Не сопоставлено» (отдельного показателя «Прочие списания» из ТЗ §11.4 в D-01 нет — в таблице §11.5 его нет). Счета не затрагиваются |
| `POST bank/imports/<id>/reconcile` | «Сверить» — автосверка загрузки `loaded` (после разбора она идёт сама; ручка — если та упала). Другой статус — 409 `E-STATE-01`. Ответ — карточка загрузки (`status: reconciled`, `totals`) |
| `GET bank/imports/<id>/impact` | Для диалога «Отменить загрузку»: `{invoices, lines}` — сколько счетов (с действующими или проверяемыми сопоставлениями строк загрузки) и действующих строк она затронет |
| `POST bank/imports/<id>/cancel` (`{comment?}`) | «Отменить загрузку» `reconciled` или `loaded` (иначе 409 `E-STATE-01`), мягко: строки и их сопоставления получают `cancelled_at` (сопоставления — ещё и `cancelled`), статусы сверки затронутых счетов пересчитываются, загрузка — `cancelled`. Ключи дублей строк освобождаются — та же выписка грузится и сверяется заново; отметка оплаты БУХ, которую держала сверка (`paid_bank_amount > 0`), снова отменяема. Ответ — карточка |
| `GET bank/imports/<id>/export` | «Экспорт результата» — xlsx `Сверка ВП-….xlsx` из трёх листов: «Сопоставлены», «Требуют проверки» (+ «Причина»), «Не сопоставлены» (+ «Номера в назначении»). Колонки строки: дата, № ПП, получатель, БИН, сумма, валюта, назначение; у сопоставленных и проверяемых — по строке листа на каждое сопоставление: счёт, сумма счёта, сумма сопоставления, «Оплачено по банку всего», статус сверки, «Вручную». Суммы — числа `#,##0.00`, даты — даты. Исключённые строки в выгрузку не входят (их нет среди вкладок ТЗ §11.2) |

**Дашборд D-01 «Оплаты»** (ТЗ §11.5, REQ-018; этап 4 A, задача 5 — A4.3).
Узел `bpp.dashboard` view (ФД, ТД, ОД, ГД, БУХ), иначе 403 `E-ACC-01`;
подмодуля нет — гасится вместе с модулем. Без кэша: цифры свежие при каждом
открытии и после каждой загрузки выписки.

| Метод и путь | Что делает |
|---|---|
| `GET dashboard/payments` (`?period_from=&period_to=&project_id=&article_id=&counterparty_id=&author_id=`) | `{filters, sections, authors, indicators, article_chart, weekly_paid, top_counterparties, as_of}`. `sections` — `{invoices, bank, budget}`: включены ли у компании `bpp_invoices`, `bpp_bank`, `bpp_budget` (экран пишет «подмодуль выключен», а не «данных нет»). `authors` — `[{id, name}]` для фильтра «Автор счёта»: авторы счетов, видимых пользователю по правилам реестра (`GET invoices`), без остальных фильтров дашборда, по имени; учётки нет — `name: null`; выключен `bpp_invoices` — `[]` (кадровый список сотрудников не годится: у ролей дашборда нет прав `hr`). `indicators` — `[{key, label, count, amount, link}]` в порядке ТЗ: `fd` (вкладка «На решение ФД»), `to_pay` («К оплате» + «Оплачено частично»), `awaiting_docs`, `bank_unconfirmed` (вкладка «Оплачено, банк не подтвердил» и последняя отметка БУХ старше 3 банковских дней), `full`, `underpaid` (сумма — Σ(сумма − оплачено по банку)), `overpaid` (Σ(оплачено по банку − сумма)), `no_mark` (статус сверки ≠ `no_data`, статус счёта без отметки оплаты БУХ — ссылка фильтрами `status` и `recon_status`), `unmatched` (строки выписки «Не сопоставлена» загрузок `loaded`/`reconciled`, ссылка — реестр загрузок `/bpp/bank?period_from=&period_to=` (только период: загрузки, чей период выписки с ним пересекается; без периода — `/bpp/bank`) и только держателю `bpp.bank` view — ФД, БУХ; остальным `link: null`); `amount` — в KZT (`amount_kzt`; недоплата и переплата — по курсу счёта; счёт в валюте без курса в KZT-сумму не входит — как его пустой `amount_kzt`, в `count` входит; строка выписки в валюте — по курсу НБРК на дату платежа, без курса — вне суммы). Выключен у компании `bpp_invoices` — показателей по счетам нет в ответе вовсе, графики оплат и `authors` пустые; выключен `bpp_bank` — нет `bank_unconfirmed`, `full`, `underpaid`, `overpaid`, `no_mark`, `unmatched`, графики оплат пустые, `paid_fact` — `null`; выключен `bpp_budget` — `article_chart: []`. `link` — адрес реестра счетов фронта `/bpp/invoices?…` с параметрами ручки `GET invoices`: `total` реестра по ссылке равен `count`. Фильтры проекта, статьи, контрагента и автора — у всех показателей по счетам и в ссылках (у `unmatched` — только контрагент, по БИН получателя). Период — по дате платежа в выписке и только у банковских показателей (`full`, `underpaid`, `overpaid`, `no_mark`, `unmatched`) и графиков, в ссылку — `bank_date_from`/`bank_date_to`; очереди — на текущий момент. `article_chart` — `[{article_id, code, name, limit, committed, paid_fact}]` по статьям действующей версии бюджета проекта (без `project_id` или без бюджета — `[]`); `paid_fact` — «Оплачено факт» CALC-007 (`services/bank/recon.paid_fact_by_article`): Σ действующих сопоставлений строк выписки по счетам статьи (`Invoice.article_id`), без отменённых строк и загрузок, в валюте счёта — как «Задействовано». `weekly_paid` — `[{week_start, amount}]` (неделя с понедельника, недели периода без платежей — нулём), `top_counterparties` — `[{counterparty_id, name, amount}]`, топ-10; оба — «Оплачено по банку» (действующие сопоставления, D-S4-1) в KZT. Неверная дата, «по» раньше «с», период длиннее 5 лет (1827 дней; недельный график заполняет нулями каждую неделю — поле `period_to`), не UUID, не целый автор — 422 `E-VAL-01` с полем. Период с одной открытой границей не ограничен, но шире 5 лет `weekly_paid` отдаёт только недели с платежами. Фильтр контрагента у `unmatched` сравнивает БИН без пробелов и регистра — как автосверка и кандидаты |

**Обзор модуля** (ТЗ §05, §17; B, 01.10 — стартовая страница раздела по ролям). Гейт `bpp:read`; своего
подмодуля у ручки нет. Блок приходит, только если у пользователя есть право просмотра его узла и у компании
включён его подмодуль: нет права или рубильник `bpp_*` выключен — нет ключа (а не нули); несколько ролей —
объединение. Числа считаются на выборках реестров (`visible` каждого: «свои» СН и ПМ, проекты-участия ПМ,
группы статей) и совпадают с `total` реестра по его ссылке; деньги — только при `shows_money` (право
`bpp.invoices` view: у АДМ — количества без сумм, ТЗ §17). Без кэша.

| Метод и путь | Что делает |
|---|---|
| `GET overview` | `{shows_money, approvals, budgets?, requests?, plan?, agreements?, invoices?, accountable?, bank?, dashboard?, alternatives?, kpi?, admin?}`. `approvals` — `{pending}`: задачи signoff по документам `bpp.*`, ждущие решения пользователя (`signoff.pending_for_user`). `budgets` (`bpp.budgets` view, `bpp_budget`) — `{total, approved, draft, can_create, projects?}`, `projects` — бюджет каждого проекта отдельно (решение 01.10: суммы разных проектов не складываются): `[{budget_id, project: {id, code, name}, currency_code, limit_amount, committed, available}]` по утверждённым бюджетам, итоги — по видимым строкам (как реестр L-01: СН и ПМ — свои группы статей); проект без строк пользователя не показывается; по коду проекта. `requests` (`bpp.requests` view, `bpp_requests`) — `{total, draft, in_approval, rework, approved, can_create}`. `plan` (`bpp.plan` или `bpp.plan.all` view, `bpp_requests`) — `{open}`: открытые позиции; у СН и ПМ — свои по всем ролям инициатора (реестр показывает одну роль за раз). `agreements` (`bpp_agreements`) — `{total, draft, on_review, rework, active}`. `invoices` (`bpp_invoices`) — `{total, draft, returned, tabs}`; `tabs` — счётчики вкладок реестра L-06 по правам: `fd` (`bpp.invoices.decision` edit), `to_pay` и `docs_provided` (`bpp.invoices.payment` edit), `awaiting_docs` (`bpp.invoices` create или `bpp.invoices.closing_docs` edit), `bank_unconfirmed` (`bpp.bank` view, `bpp_bank`); число = `total` ответа `GET invoices?tab=<вкладка>`. `accountable` (`bpp_accountable`) — `{total, awaiting_report, can_create, awaiting_accounting?}` (последнее — при `bpp.accountable.payment` edit). `bank` (`bpp.bank` view, `bpp_bank`) и `dashboard` (`bpp.dashboard` view) — `{}`: раздел открыт. `alternatives` (`bpp_alternatives`) — `{feed, submitted?, mine_submitted?}`: документы ленты L-09, поданные АП в ожидании решения (ФД, ТД, ОД, ГД — `alternatives.read.sees_all`), свои поданные (с правом подавать). `kpi` (`bpp.kpi` view, `bpp_alternatives`) — `{preliminary, confirmed, saving_confirmed?}`, видимость как у отчёта R-01 (СН — свои). `admin` (`bpp.settings` или `bpp.routes` edit) — `{no_executor, routes, settings, refdata, projects}`: идущие процессы документов модуля с этапом «Нет исполнителя» (`signoff.interface.count_no_executor`) и какие разделы администрирования открыты. |

**Сводка группы по БЗО (A8.1, D-S7-8)** — `GET /api/bpp/v1/holding/summary` (`views_holding.py`, `services/holding/summary.py`).
Три замка: гейт модуля `bpp:read` → узел `bpp.holding` view (ФД и ГД; `EXPLICIT_ONLY`, `access/0023`) → поддомен
компании вида «холдинг» (`companies.is_holding`; платформенный администратор проходит вид компании). На поддомене
дочерней — 403 даже у директора с унаследованными ролями; во время `migrate_companies` — 503 «пересобираются».
Ответ `{companies: [{company_slug, company_name, budgets, budgets_other_currency, limit_kzt, invoices_to_pay:
{count, amount_kzt}, invoices_paid: {count, amount_kzt}, agreements_active}], totals}` — агрегаты SQL по
представлениям `holding.bpp_*` (читатели `apps/bpp/holding_models.py`): `limit_kzt` — Σ строк действующей версии
утверждённых бюджетов в KZT (бюджеты в другой валюте — отдельным счётчиком), «к оплате» — статусы «К оплате» и
«Оплачено частично» (вкладка реестра), «оплачено» — «Оплачено», «Ждёт закрывающих», «Документы предоставлены»,
«Закрыт»; «Задействовано» не входит. Суммы совпадают с `total`/`totals` реестров компаний.

**Альтернативы (A5.1)** — подмодуль `bpp_alternatives`, префикс `/api/bpp/v1/alternatives/…` (ТЗ §12.1, §12.3,
§12.7, BR-090…092; этап 5 A, задачи 2 и 4). Альтернативное предложение (АП, `АП-ГГГГ-NNNNNN`) — другой контрагент на часть
или все позиции исходного документа: счёта без договора «На рассмотрении ФД» или договора «На согласовании» (окно
подачи, BR-090; после решения ФД или конца согласования подача и отзыв — 422 `E-STATE-01`). Создаёт держатель
`bpp.alternatives` create (по матрице — СН; ПМ — 403, D-S5-1); отзывать, править и подавать может только автор, причём
правка и подача черновика снова требуют create (сняли роль — 403 `E-ACC-01`, `allowed_actions` — только `delete`;
удалить черновик и отозвать поданную автор может и без неё).
Все POST/PATCH/DELETE идемпотентны (`Idempotency-Key`), изменяющие несут `version` (устарела — 409 `E-CON-01`).
Цена позиции — за единицу, с НДС, если он есть; суммы — строками. КП прикладывается через `/api/files/v1`
(владелец `bpp.alternative_offer`, тип `alternative_offer`, до 5 файлов, обязателен для подачи).

| Метод и путь | Что делает |
|---|---|
| `POST alternatives/offers` `{source_type: invoice\|agreement, source_id}` | Черновик (201): все позиции исходного документа без цен, валюта исходного; `own_document` (BR-092, автор АП = автор документа), `author_role` (`sn`/`pm` по группе статей), снимок `project_id`/`article_id`. Отказы — 422 `E-VAL-01` на `source_id`: счёт по договору («Альтернатива к счёту по договору не подаётся»), открытый договор (D-S5-5), допсоглашение, лимит документа («К документу уже подано N альтернатив — это лимит»), лимит автора (СН — одна действующая АП на документ, ПМ — до трёх); окно закрыто — 422 `E-STATE-01`; неизвестный документ или вид — 404 |
| `GET alternatives/offers/<id>` | Карточка F-07: поля АП, `source` (`type`, `id`, `number`, `status`, `amount`, `currency_code`, `counterparty`, `author_id`/`author_name`, `alt_limit`, `window_open`, `url`), `project`, `article`, `author_name`, `counterparty`, `lines` (`source_line_id`, `item`, `name`, `qty`, `source_price`, `price`, `amount`, `deviation_pct` — (цена − исходная) / исходная × 100, плюс — дороже), `more_expensive`, `files`, `allowed_actions` (`save`/`submit`/`delete`/`withdraw`), `version`. Видимость (`read.can_view`, она же у журнала `history/bpp.alternativeoffer/<id>` и КП): автор; черновик — только он; поданную — ФД, ТД, ОД, ГД и автор исходного документа (ПМ — только к своим документам); иначе 404 |
| `PATCH alternatives/offers/<id>` `{version, counterparty_id, lines: [{source_line_id, price}], currency_code, delivery_date, payment_terms, payment_terms_note, justification, with_vat, vat_rate}` | Правка черновика автором; пересчитываются НДС (ставка страны контрагента на сегодня, `vat_rate` вручную — `vat_source: manual`), суммы строк, `amount`, `rate`/`amount_kzt` (курс НБРК; нет курса — `null`), `source_amount_kzt` (Σ выбранных позиций исходного документа по его курсу, D-S5-3) и экономия CALC-013 (`saving_amount`, `saving_pct` — только когда у каждой позиции есть цена). `lines` — набор позиций (минимум одна, `price > 0`, `null` — цена ещё не введена). 422 `E-VAL-01` на поле: `counterparty_id` (BR-091: совпадает с исходным или с другой действующей АП; заблокирован — `E-CTR-01`), `lines`, `delivery_date` (≥ сегодня), `payment_terms` (`full_prepay`/`partial_prepay`/`postpay`), `justification` (10–2000 знаков), `vat_rate` (0–100), `currency_code`; значение вне диапазона столбца — тот же 422, не 500 |
| `DELETE alternatives/offers/<id>?version=` | Удалить черновик (физически, вместе с файлами) |
| `POST alternatives/offers/<id>/submit` `{version}` | Подать: под замком исходного документа проверяются окно (422 `E-STATE-01`), лимит документа («Подано» + «Выбрано» < `alt_limit`), лимит автора, обязательные поля и КП (422 `E-VAL-01` со списком `fields`: `counterparty_id`, `lines`, `delivery_date`, `payment_terms`, `justification`, `files`), курсы (422 `E-REF-05` на `rate` или `source_id`), обоснование удорожания ≥ 30 знаков. Дальше — «Подано», журнал и уведомление ФД и автору исходного документа со ссылкой на него |
| `POST alternatives/offers/<id>/withdraw` `{version}` | Отозвать «Подано», пока окно открыто (иначе 422 `E-STATE-01`); освобождает место в лимитах и контрагента |
| `POST alternatives/sources/<invoice\|agreement>/<id>/limit` `{limit}` | Поднять лимит АП на документ (`alt_limit`, по умолчанию 3): только автор документа — СН, окно открыто, `limit` от числа «Подано» + «Выбрано» до 10, иначе 422 на `limit`; чужой — 403. Ответ `{source_type, source_id, alt_limit}` |
| `GET alternatives/feed` (`?kind=invoice\|agreement&author_id=&project_id=…&article_id=…&counterparty_id=&q=&amount_from=&amount_to=&sent_from=&sent_to=&without_offers=1&mine=yes\|no&source=<type>:<id>&page=&page_size=25\|50\|100`) | Лента L-09 «Закупки для альтернатив» `{items, total, page, page_size}` (ТЗ §12.2): счета без договора «На рассмотрении ФД» и договоры «На согласовании» (кроме открытых и допсоглашений — к ним АП не подаётся), в том числе свои; новые отправки сверху. Строка: `source_type`, `source_id`, `number`, `kind_label`, `url`, `author_id`/`author_name`, `project`, `article`, `counterparty` (`id`, `name`, `reg_number`), `positions` (`names` — первые 3 наименования, `more`, `count`), `amount` (в валюте документа, по ней же фильтр суммы), `currency_code`, `sent_at` (последняя запись журнала «отправлен»), `offers_count` (АП «Подано» и «Выбрано»; «Отозвано», «Аннулировано» и черновики не считаются), `alt_limit`, `my_offer` (`id`, `number`, `status`, `status_label` — последняя неаннулированная своя АП, иначе `null`). `project_id`/`article_id` повторяемые, `q` — по наименованию позиций. СН и руководство видят все документы (в пределах видимых проектов), ПМ — свои; без `bpp.alternatives` view — 403 `E-ACC-01`; неверный параметр — 422 `E-VAL-01` на нём |
| `GET alternatives/sources/<invoice\|agreement>/<id>/comparison` | Сравнение (ТЗ §12.4 п.2): `source` (колонка исходного документа: `number`, `status`, `counterparty` со страной `country_code`/`country_name`, `amount`, `currency_code`, `amount_kzt`, НДС, `delivery_date` — самая ранняя дата потребности позиций, `author`) и `offers` — видимые АП (чужие черновики — нет; СН, не автор документа, видит только свои) с `counterparty`, суммой, НДС, `source_amount_kzt`, `saving` (`amount`, `pct`, `more_expensive`), сроком, условиями оплаты, `files` (КП), `author`, статусом. `positions`: по каждой позиции `source_price`, `source_amount` и `offers: {<offer_id>: {price, amount, deviation_pct}}`. Плюс `limit`, `submitted_count` («Подано» + «Выбрано»), `window_open`, `can_propose` (кнопка «Предложить альтернативу»: право create, окно BR-090, вид документа, лимиты документа и автора) с причиной `propose_blocked_reason`, `my_offer_id`. Документ не видно (ПМ — чужой) — 404, без `bpp.alternatives` view — 403 |
| `GET alternatives/offers?mine=1&status=` (`status` повторяемый, `page`, `page_size`) | «Мои альтернативы» `{items, total, page, page_size}`: свои АП, новые сверху; строка — `id`, `number`, `version`, `status`, `source` (`type`, `id`, `number`, `kind_label`, `url`), `counterparty`, суммы, экономия, `more_expensive`, даты. `mine=0` или неизвестный статус — 422 |

Жизненный цикл АП без отдельных ручек — по событиям исходного документа (этап 5 A, задача 3,
`services/alternatives/lifecycle.py`; хуки стоят в сервисах счёта и договора, в той же транзакции, что смена статуса):

- **Уведомление снабженцам** (ТЗ §12.2): при каждой отправке счёта без договора и договора (не открытого и не
  допсоглашения), в том числе повторной, — всем держателям `bpp.alternatives` create, кроме автора документа (e-mail и
  Telegram — по настройкам получателя): «ПМ Иванов А. отправил счёт СЧ-2026-000140 на 2 800 000,00 KZT, ТОО „Альфа“.
  Можно предложить альтернативу» (у договора — «договор ДГ-…»), ссылка `/bpp/alternatives?source=<invoice|agreement>:<id>`,
  событие `bpp.alternative_window`. Подмодуль `bpp_alternatives` выключен у компании — уведомления нет.
- **Закрытие АП** (ТЗ §12.4 п.6–7, D-S5-6): «Оплатить» по счёту и утверждение договора в исходном варианте — «Подано» →
  «Не выбрано», черновики → «Аннулировано»; «Не к оплате», возврат на доработку, отмена счёта, отклонение, доработка
  и отзыв договора — «Подано» и черновики → «Аннулировано». Причина — в `closed_reason` карточки, запись журнала
  (`not_selected`/`annulled`) и уведомление автору АП (событие `bpp.alternative_closed`, ссылка
  `/bpp/alternatives/<id>`). Место в лимитах освобождается; при повторной отправке документа окно открывается снова и
  АП подаётся новой строкой (тот же контрагент — можно). Подача и отзыв к уже решённому документу — 422 `E-STATE-01`
  раньше проверки статуса АП, поэтому закрытый черновик отвечает причиной «Документ уже решён».
- **Выбор** — ручки B5.1 поверх `lifecycle.mark_selected` (выбранная → «Выбрано» с `decided_at` и комментарием,
  прочие → «Не выбрано»/«Аннулировано», автору выбранной — уведомление `bpp.alternative_selected`; повторная замена
  документа — 409 `E-STATE-01` «Документ уже заменён альтернативой», BR-096). Варианты голоса договора —
  `options_for`/`check_option` (`original` и `offer:<id>` поданных АП).

**KPI (A5.2)** — подмодуль `bpp_alternatives`, префикс `/api/bpp/v1/kpi/…` (ТЗ §12.5–12.6, R-01;
этап 5 A, задача 5). Запись KPI заводит выбор альтернативы (B5.1, `kpi.create_preliminary`), дальше её ведёт
статус НОВОГО документа: хуки счёта и договора зовут `kpi.sync_for_document`. Права — узел `bpp.kpi`:
`view` (ФД, ОД, ГД; СН — только свои строки и записи) и `edit` (ФД, аннулирование); ТД, БУХ, ПМ — 403 `E-ACC-01`.

| Метод и путь | Что делает |
|---|---|
| `GET kpi/report` (`?period_from=&period_to=&buyer_id=&project_id=&article_id=`) | R-01 `{rows, total, filters}`. Строка — покупатель: `buyer_id`, `name`, `role` (`sn`/`pm`), `role_label`, `submitted` (АП «Подано», «Выбрано», «Не выбрано» по `submitted_at` в периоде; «Отозвано» и «Аннулировано» не входят), `selected` (записи любого статуса по дате выбора), `confirmed` (KPI-001), `share_pct` (KPI-004 = `confirmed / submitted × 100`, `null` при нуле «подано»), `saving` (KPI-002, Σ положительной экономии «Подтверждён»), `overspend` (KPI-003, Σ модуля отрицательной; из `saving` не вычитается), `own_document_count`. Деньги — строками; `total` — по всем покупателям. Период — включительно, в поясе платформы. СН получает только свою строку |
| `GET kpi/records` (те же фильтры + `status=preliminary\|confirmed\|annulled`, `own_document=1\|0`, `limit` ≤ 200, `offset`) | `{items, total, filters}` — записи для перехода из ячейки отчёта: номера и ссылки (`source_url`, `result_url`, `offer_url`), суммы в KZT, экономия, статус, `own_document`. СН — только свои |
| `GET kpi/records/<id>` | Карточка записи; чужая (для СН) и несуществующая — 404 |
| `POST kpi/records/<id>/annul` `{comment, version}` | Ручное аннулирование ФД (`bpp.kpi` edit): комментарий ≥ 10 знаков, иначе 422 `BR-060`; уже аннулирована — 409 `E-STATE-01`; устаревшая `version` — 409 `E-CON-01`. Идемпотентна. Ответ — карточка |
| `GET kpi/report/export` (те же фильтры отчёта) | xlsx: лист «KPI снабжения» (строки и итог) и «Записи KPI»; суммы и счётчики — числа. Права и охват — как у отчёта |

Статус записи по новому документу (D-S5-7): счёт `paid`/`awaiting_docs`/`docs_provided`/`closed` — «Подтверждён» (сумма и
экономия замораживаются), `not_payable`/`cancelled`/`replaced` — «Аннулирован»; договор `active`/`fulfilled` — «Подтверждён»,
`rejected`/`replaced` или `terminated` без счетов «Оплачено» — «Аннулирован»; удалённый черновик нового документа —
«Аннулирован» («Новый документ удалён»). Пока «Предварительный» — сумма нового документа и экономия пересчитываются на
каждой смене его статуса, включая отправку (не на каждой правке черновика). «Подтверждён» не откатывается (снятая
отметка БУХ, допсоглашение), «Аннулирован» финален. Договор, расторгнутый без оплаченных счетов, аннулирует KPI
окончательно: счёт по нему, оплаченный уже после расторжения, запись не возвращает.

**Параметры модуля** — вкладка «Параметры модуля» экрана «Настройки» (ТЗ §05
п.10), `views_settings.py`; подмодуля нет, гасятся вместе с модулем. Реестр
правимых ключей — на сервере (`services/core/settings.EDITABLE`); значение
лежит в `ModuleSetting` схемы компании, строки нет — умолчание модуля.
Служебные строки (итог ночной сверки `committed_check_last`) ручки не
показывают и не принимают. Чтение — `bpp.settings` view (ФД, АДМ), правка —
`bpp.settings` edit (АДМ), иначе 403 `E-ACC-01`. Смена пишется в журнал:
`GET history/bpp.modulesetting/<ключ>` — тому, кто видит параметры.

| Метод и путь | Что делает |
|---|---|
| `GET settings` | Параметры `[{key, label, value, default, kind: integer, min, max, help, updated_at}]` в порядке реестра; `updated_at: null` — параметр не меняли, действует умолчание. Сейчас один — `counterparty_verified_threshold` (порог метки «Проверенный» контрагента, 1…100, по умолчанию 3) |
| `PATCH settings/<ключ>` (`{value}`) | Сменить параметр; ответ — параметр в том же виде. Не целое или вне `min`…`max` — 422 `E-VAL-01` с полем `value`; ключ вне реестра (в том числе служебный) — 404 `E-NOT-FOUND`. То же значение — без записи и строки журнала. Идемпотентна (`Idempotency-Key`) |

`GET history/<тип>/<id>` — журнал изменений документа (`bpp.budget`,
`bpp.purchaserequest`, `bpp.accountablefundsrequest`, `bpp.counterparty`,
`bpp.orgbankaccount`, `bpp.statementtemplate`, `bpp.bankimport` — загрузка,
файл, итог разбора), читает тот, кто видит документ.

`GET me` — ТЗ §23 GetCurrentUser: `{article_groups: [...], initiator_roles:
["sn"|"pm", …]}` — группы статей, открытые пользователю (BR-010), и роли, в
которых он может подать заявку на закупку (группа `supply` → `sn`, `pm` →
`pm`); правило одно с сервисом заявки (`services/actor.py::Actor`).

**Экспорт реестров в xlsx и печать в PDF** (ТЗ §19, D-32, A2.2, задача 6) —
`services/core/export.py`/`printing.py`. Экспорт — не отдельная ручка на
каждый реестр, а общий ответ его ручки реестра: любая `GET`-ручка реестра
модуля принимает `?format=xlsx` (вместе со своими фильтрами, без пагинации)
и вместо страницы `{items, …}` отвечает
`export.respond(request, name=, columns=, rows=, count=, rebuild=)`,
колонки — `export.Column(key, title, kind)`, `kind` —
`text|money|decimal|date|datetime`. Подключено у **контрагентов**
(`GET counterparties?format=xlsx`, задача 6), **бюджетов**, **заявок** и
**плана закупок** (остаток B, B-3). У реестров с видимостью «свои» права
заказчика едут в пересборку фоновой выгрузки: `Actor.export_identity()` →
`{user_id, company, is_superuser}` в `rebuild`, `Actor.for_user(...)` в
задаче:

- до 10 000 строк — xlsx сразу тем же запросом (`Content-Disposition:
  attachment`, имя — `filename*`); суммы — числа с форматом `#,##0.00`
  (в русской локали Excel — «1 250 000,00»), даты — датой, время — в поясе
  платформы; пустая выборка — только заголовки;
- больше и до 50 000 — фоном: ручка реестра отвечает
  `{"id", "status": "queued", "detail"}`, Celery-задача
  `apps.bpp.tasks_export.build_export` пересобирает выборку функцией
  `rebuild`, кладёт файл в `apps.media_files` (scope `generic`, приватный) и
  шлёт заказчику уведомление центра (`target_type="bpp.export"`, ссылка —
  экран фронта `/bpp/exports/<id>`); отказ сборки — уведомление с причиной;
- больше 50 000 — 422 `E-EXP-01`, до всякой работы.

| Путь | Метод | Заметки |
|---|---|---|
| `GET exports/<id>` | GET | `bpp:read`. Фоновая выгрузка `{id, name, status: queued\|done\|error, row_count, error, created_at, finished_at}`; у готовой — ещё `url` (временная подписанная ссылка на файл) и `expires_at`, и каждая выдача ссылки пишется в журнал модуля (`AuditLog`, `bpp.exportjob`, `file_downloaded` с IP и user-agent — ТЗ §25.2). Только заказчику: чужая, несуществующая и неверный UUID — 404 `E-NOT-FOUND` (не 403: существование чужой выгрузки не подтверждаем); файл пропал из хранилища — тоже 404 |

Печать — `printing.render_html/render_pdf/pdf_response(template, context,
filename=)`, WeasyPrint; шаблон `templates/bpp/print/base.html`
наследуется документами модуля (заявка — `print/purchase_request.html`,
остальные — задачи этапа 3): номер, статус, автор,
дата, таблица (блок `body`, по умолчанию — из контекста `table`), «Лист
согласования»; место под фирменный бланк — колонтитулы (блоки
`letterhead_header`/`letterhead_footer`, Q-B31, ожидаются отдельно).
`Content-Disposition: inline` — PDF открывается в браузере, а не
скачивается.

---

## `apps.tender` — `/api/tender/v1` (тендерный модуль закупок)

Тендерный модуль: заявка на закуп → запрос предложений поставщикам → выбор → передача в БЗО. ТЗ — [docs/tz/TZ-tender-procurement-v1.0.md](docs/tz/TZ-tender-procurement-v1.0.md), мастер-план — [docs/plans/2026-10-06-tender-master-plan.md](docs/plans/2026-10-06-tender-master-plan.md), план этапов 0–2 (формы ответов, правила) — [docs/plans/2026-10-07-tender-stages-0-2-plan.md](docs/plans/2026-10-07-tender-stages-0-2-plan.md). Все ручки — JWT + компания + `api_view(module="tender", level=read|write)` и узлы `tender.*`; ошибки — `{detail, code, fields}` (`E-CON-01` версия, `E-STS-01` статус, `E-TND-01…04`), ошибки типов тела — штатный 422 Pydantic. Портал поставщика (`supplier/<token>`, без JWT) — ниже, план этапа 3 — [docs/plans/2026-10-07-tender-stage3-portal-plan.md](docs/plans/2026-10-07-tender-stage3-portal-plan.md).

**Заявки на закуп** (`tender.requests`; «свои» — автор, все — `tender.requests.all`):

| Метод и путь | Назначение |
|---|---|
| `GET/POST requests` | Реестр `{results, total, page, page_size}` (фильтры `status`, `project_id`, `q`) / черновик (номер `ЗТ-ГГГГ-NNNNNN`) |
| `GET/PATCH/DELETE requests/<id>` | Карточка (`allowed_actions`, `items`, `parts` с `bpp_number`/`bpp_status`, `version`) / правка автором в draft/rework / удаление ни разу не отправленного черновика (`?version=`) |
| `POST requests/<id>/submit` | `{version}` — разбить на части (статья × вид, доставка и СМР отдельно) и отправить ЗЗ в БЗО (`bpp.submit_request_from_tender`, маршрут ТД → ОД, резерв бюджета) |
| `POST requests/<id>/withdraw` · `cancel` | `{version}` / `{version, comment}` (≥ 10) |
| `POST requests/<id>/parts/<part_id>/exclude` | `{version}` — исключить отклонённую часть |
| `GET requests/budget?project_id&article_id&role` | Остаток статьи (в правах пользователя) |
| `GET requests/articles?project_id&role` · `requests/projects?q&role` | Статьи бюджета проекта группы роли · проекты для выбора (ПМ — участия) |
| `GET requests/<id>/history` | Журнал изменений заявки `[{id, action, actor_id, actor_name, changes, comment, created_at}]` — тому, кто видит заявку; иначе 404, как на несуществующую |

Статус заявки — свёртка статусов её ЗЗ (слушатель `bpp.register_request_listener` в той же транзакции). Файлы ТЗ и чертежей — панель `/api/files/v1` (владелец `tender.request`, тип `tender_spec`).

**Обзор** — `GET overview`: стартовая страница раздела. Блок приходит только при праве просмотра его узла: `requests` (`tender.requests` view) — `{total, by_status, can_create}`, `tenders` (`tender.tenders` view) — `{total, by_status, queues: {to_open, award, delivery}, can_create}`, `approvals` — `{pending}` (задачи signoff по предметам `tender.*`, если сервис включён). Числа — на выборках реестров: каждое совпадает с `total` реестра с тем же `status`/`queue`.

**Тендеры и участники** (`tender.tenders`, `tender.tenders.all`, `tender.prospects`):

| Метод и путь | Назначение |
|---|---|
| `GET/POST tenders` | Реестр (фильтры `status`, `request_id`, `q`; очередь `queue=to_open` — приём идёт, а срок прошёл или ответили все, `award` — «Вскрыт»/«Возвращён на доработку», `delivery` — «Документы в БЗО»/«Поставка»; неизвестная — 422) / объявить тендер по утверждённой заявке `{request_id}` (номер `ТН-ГГГГ-NNNNNN`, один активный на заявку — 409 `E-TND-01`) |
| `GET tenders/<id>/history` | Журнал изменений тендера (публикация, приглашения, вскрытие, выбор, передача, приёмка) `[{id, action, actor_id, actor_name, changes, comment, created_at}]` — тому, кто видит тендер; иначе 404 |
| `GET/PATCH tenders/<id>` | Карточка (`allowed_actions`, `payment_scheme`, `counters`, `invitations` — у каждого свои `allowed_actions`) / правка черновика, проверяющего качества |
| `PUT tenders/<id>/payment-scheme` | `{kind: prepay\|advance\|postpay, advance_pct?, postpay_days?}` — шаблоны 1–3 |
| `POST tenders/<id>/publish` · `extend` · `cancel` | Публикация — `{links: [{invitation_id, link}]}` (ссылки показываются один раз, в БД только SHA-256 токена) и письма-приглашения со ссылкой в outbox · новый срок (письмо о продлении тем, у кого есть ссылка) · отмена с причиной (заявка — снова «Утверждена», письмо об отмене) |
| `GET/POST tenders/<id>/invitations` | Участники: активный контрагент БЗО (+ контакт) или потенциальный поставщик; после публикации ответ несёт `link` (и письмо уходит сразу). У приглашения `status`: `link_issued` «Ссылка выпущена» (письмо ещё не ушло) → `sent` «Письмо отправлено» (SMTP принял, `sent_at`) / `delivery_error` «Ошибка отправки» (`delivery_error` — текст отказа SMTP, outbox повторяет) → `opened` … |
| `POST tenders/<id>/invitations/<inv>/revoke` · `reissue` · `reset-device` | Отозвать (неотправленные письма — «Отменено») · перевыпустить ссылку (`{link}`, старая недействительна, привязки устройств сняты, новое письмо-приглашение, неотправленное старое отменяется) · сбросить привязку. Можно только то, что есть в `allowed_actions` приглашения (`tenders.invitation_actions`): отзыв — в черновике и на приёме, перевыпуск — пока приём идёт (срок не прошёл), сброс устройства — у любого не отозванного приглашения с выпущенной ссылкой, в том числе после срока и итога (поставщик со сменённым устройством смотрит итог, M-03); иначе 409 `E-STS-01` |
| `GET tenders/<id>/invitations/<inv>/events` | Журнал портала по приглашению: `[{id, kind, ip, user_agent, meta, created_at}]` (`bound`, `bind_refused`, `offer_saved`, `offer_submitted`, `offer_withdrawn`, `declined`, `file_uploaded`, `file_removed`, `device_reset`, `otp_sent`, `otp_send_failed`, `otp_rejected`, `device_rebound`) |
| `GET/POST contacts?counterparty_id` · `PATCH/DELETE contacts/<id>` | Контакты контрагентов (несколько адресов на компанию; `{email, name, phone, is_primary, is_active}`) — справочник модуля, правит держатель `tender.prospects` по признаку `create`/`edit`/`delete` (экран — диалог «Добавить участника») |
| `GET/POST prospects` · `GET/PATCH prospects/<id>` | Потенциальные поставщики без БИН |
| `GET counterparties?q` | Поиск активных контрагентов БЗО |

**Портал поставщика** (`/api/tender/v1/supplier/<token>/…`, без JWT; T3.1–T3.8). Доступ — пара «токен ссылки + cookie устройства»: в БД только SHA-256 токена и секрета. Cookie — `__Secure-tender_device` (`HttpOnly; Secure; SameSite=Strict; Path=/api/tender/v1/supplier/`, живёт до срока + 30 дней); на стенде без HTTPS (`TENDER_PORTAL_INSECURE_COOKIE`, только `settings.dev`/`test`) — `tender_device` без `Secure`. Компания — по поддомену: токен другой компании, неизвестный, отозванный, перевыпущенный и тендер-черновик — одинаковый 404 «Ссылка недействительна»; архивная компания — 404, выключенный сервис — 503. Каждая ручка, кроме карточки, `bind` и `otp/*`, требует cookie привязанного устройства (иначе 403 `E-TND-06`, `details.rebind`). Небезопасные методы — `Origin` хоста компании (иначе 403 `E-ACC-01`) и тело `application/json` (415 `E-VAL-02`; `multipart/form-data` — только у загрузки файла); тело разбирается после проверки устройства, ошибка тела — 422 `E-VAL-01` в конверте портала. Лимиты — `TENDER_PORTAL_TOKEN_LIMIT` (120/мин на токен), `IP_LIMIT` (300/мин на IP), `BIND_LIMIT` (10/ч на токен), `UPLOAD_LIMIT` (30/ч на приглашение): 429 `E-RATE-01` + `Retry-After` + `details.retry_after`. Ответы — белым списком: ни плановых цен, ни бюджета, ни других участников (сторож `test_portal_whitelist.py` проходит каждый маршрут). IP в журнале — только `X-Real-IP`.

| Метод и путь | Назначение |
|---|---|
| `GET supplier/<token>` | Промежуточная карточка, ничего не пишет: `{company_name, tender_number, deadline_at, intake_open, bound}` |
| `POST supplier/<token>/bind` | Привязать устройство (`Set-Cookie`; занято — 409 `E-TND-06`), событие `bound`/`bind_refused` |
| `GET supplier/<token>/tender` | Тендер для поставщика: `customer`, номер, срок, валюта, схема оплаты, условия и адрес поставки, позиции без плановых цен, признаки доставки/СМР/аналогов/частичного, файлы ТЗ `{id, name, size}`, `intake_open`, `uploads_available` (принимаются ли файлы КП — включён ли антивирус, T-24), `participation_status`, `result` |
| `POST supplier/<token>/otp/send` | Код подтверждения на адрес приглашения (T4.2, без cookie устройства): `{sent, email: "s***@alfa.kz", expires_in: 600}`. 6 цифр, 10 минут, новый код гасит прежние; в БД — только HMAC кода, в outbox — тело с маской, письмо уходит из запроса (SMTP отказал — 503 `E-SYS-01`, код погашен). Лимиты fail-closed: `TENDER_PORTAL_OTP_SEND_LIMIT` (3/ч на приглашение), `TENDER_PORTAL_OTP_IP_LIMIT` (10/ч на IP) — 429 `E-RATE-01` |
| `POST supplier/<token>/otp/verify` | `{code}` — верный код: прежние привязки приглашения отозваны (старое устройство — 403 `E-TND-06`), это устройство привязано (`Set-Cookie`), ответ — карточка с `bound: true`; работает и после итога. Неверный, устаревший, уже использованный или погашенный новым код — 422 `E-TND-15` (`details.attempts_left`); пять неудач гасят код, шестая попытка — 429 даже с верным кодом; `TENDER_PORTAL_OTP_VERIFY_IP_LIMIT` (30/ч на IP) |
| `GET supplier/<token>/files/<doc_id>` | 302 на временную ссылку файла ТЗ этой заявки (выдача журналируется подсистемой файлов) |
| `GET/PUT supplier/<token>/offer` | Черновик (пока идёт приём — заводится на `GET`) или последняя версия + `editable`, `intake_open`, `declined`, `invitation_status`, `requisites_readonly`, `can_withdraw`, `history` / сохранить черновик `{version, …, extras: {delivery?, works?}, lines: [...], payment_scheme?, requisites?}` |
| `POST supplier/<token>/offer/submit` · `offer/withdraw` | `{version, pd_consent?}` (без согласия при первой отправке — 422 `E-TND-08`; прежняя версия → «Заменено») / `{version}` |
| `POST supplier/<token>/decline` | `{reason}` (≥ 10) — отказ от участия, черновик удаляется |
| `GET/POST supplier/<token>/offer/files` · `DELETE …/offer/files/<doc_id>` | Файлы КП черновика (тип `tender_offer`: PDF/DOCX/XLSX/JPG/PNG до 20 МБ, до 10 штук — 11-й 409, `.xml` — 415). Загрузка только при включённом антивирусе (иначе 503 `E-SYS-01`), угроза — 422 `E-FIL-08` |

После срока или вне статуса «Приём» правка, отправка, отзыв, отказ и файлы — 409 `E-TND-05` «Приём предложений завершён» (проверка под блокировкой тендера). Аналог или частичное предложение без разрешения — 422 `E-TND-09`.

**Письма, приём по часам, уведомления** (этап 4, T4.1–T4.3). Письма поставщикам — outbox `OutboundEmail` (одна строка на событие и приглашение, ключ повтора `dedup_key`; Celery `apps.tender.tasks.send_email` после коммита, 5 попыток с паузой 1…5 мин; From — `TENDER_FROM_EMAIL`, SMTP — общие `EMAIL_*`): приглашение со ссылкой (заводится там, где выпущен сырой токен: публикация, приглашение на приёме, перевыпуск; в строке тело — с заглушкой, ссылка — только AES-GCM в `link_sealed`, её расшифровывает задача отправки и стирает после приёма SMTP, отмены или последней неудачи — сырого токена в таблице нет), продление, напоминание за сутки до срока (тем, кто не подал и не отказался, и не приглашённым меньше суток назад), отмена, итог (`result_won`/`result_lost` при утверждении выбора). Ссылка — только в приглашении: в остальных письмах поставщик идёт по ней же. Beat `tender.intake_tick` (5 мин): приём с прошедшим сроком вскрывается тем же переходом, что `open` (без предложений — «Не состоялся»), напоминания, подбор застрявших писем; `tender.cleanup` (1 ч) — коды OTP старше суток. Закупщику — центр уведомлений: `tender.offer_received` (колокольчик), `tender.all_answered` (можно вскрыть досрочно), `tender.intake_closed` (вскрыт по сроку / не состоялся); раздел ежедневной сводки «Тендеры ждут вашего решения» (`tender.awaiting`: ответили все, вскрыт, возвращён, выбор утверждён).

**Вскрытие, сравнение, выбор, утверждение** (этап 5, T5.1–T5.2; спека — [docs/plans/2026-10-20-tender-stage5-spec.md](docs/plans/2026-10-20-tender-stage5-spec.md)). До вскрытия сравнение, выбор и файлы КП — 409 `E-TND-07`. Деньги — к оплате (с НДС, если поставщик плательщик), в KZT по курсу НБРК последнего дня не позже даты вскрытия (`refdata.exchange_rate_on_or_before`); нет курса — суммы в KZT `null` и предупреждение `no_rate`.

| Метод и путь | Назначение |
|---|---|
| `POST tenders/<id>/open` | `{version}` — вскрыть: после срока или когда ответили все приглашённые; без предложений — «Не состоялся». Ответ — карточка (`opened_at`) |
| `GET tenders/<id>/comparison` | `{rate_date, opened_at, suppliers, items, extras, totals: {declined, suppliers}, warnings}`: поставщики (валюта и курс, НДС, срок действия и `valid_expired`, схема оплаты, `coverage` «N из M», `total_common_kzt`/`total_full_kzt`, `saving_common_kzt` — к плану, удорожание отрицательное, файлы КП), позиции с клетками предложений (`price`, `qty`, `partial_qty`, `is_analog`, `delivery_date`, `unit_price_kzt`) и `cheapest_invitation_id`, доставка и СМР (`included_in_price`) |
| `GET tenders/<id>/comparison/export` | xlsx того же набора; формульные префиксы (`= + - @`, табуляция, CR) — текстом (`htqweb/xlsx_safe.py`) |
| `GET tenders/<id>/offers/<offer_id>/files/<doc_id>` | `{url}` — временная ссылка на файл КП вскрытого предложения; каждая выдача — `file_downloaded` в журнале файлов |
| `GET/PUT tenders/<id>/award` | Выбор: `{version, status, comment, status_comment, lines, extras, suppliers, parts: [{part_id, kind, plan_kzt, amount_kzt, over_plan_kzt}], allowed_actions}` / заменить целиком `{version, comment, lines: [{line_id, qty?, comment?}], extras: [{extra_id, comment?}]}` — автор в «Вскрыт» и «Возвращён на доработку». У позиции один поставщик, количество — не больше предложенного; доставка и СМР — только у победителя позиции (у него «в цене» выбираются сами). Не самый дешёвый вариант (цена за единицу в KZT, у доставки и СМР — сумма) — нужны общий комментарий и комментарий строки от 10 символов: 422 `E-TND-12` (`fields` — `comment`, `lines[i].comment`; `details.rows`) |
| `POST tenders/<id>/award/submit` | `{version}` — на утверждение (signoff `tender.award`, «Проверка качества → ФД»): нет выбора — 422 `E-VAL-01`; нет курса у выбранного — 422 `E-TND-10` (`details.suppliers`); выбор дороже плана сверх свободного остатка статьи — 422 `E-TND-11` (`details.deficits: [{article_id, article_code, over, available}]`); маршрута нет или он неприменим — 409 `E-SGN-01`. Утверждение — «Выбор утверждён», возврат — «Возвращён на доработку» (`status_comment`), отклонение — тоже на доработку |

Проверяющий качества — назначенный в тендере (`PATCH tenders/<id>` `{quality_reviewer_user_id, version}` до утверждения, действие `reviewer`), иначе держатели должности «Технический директор» своей компании, затем вышестоящих. Итог для поставщика — `result` портала (`awaiting`, `awarded`, `not_awarded`, `cancelled`, `failed`) и `result_items` — свои выбранные позиции победителя после утверждения.

**Передача в БЗО и поставка** (этап 5, T5.5; документы БЗО — пакет B-2, «Стык с БЗО» ниже).

| Метод и путь | Назначение |
|---|---|
| `POST tenders/<id>/handover` | `{version}` — по утверждённому выбору черновики документов БЗО на каждого поставщика и часть заявки: договор, если сумма документа в KZT выше 1000 МРП, иначе счёт (порог — на документ); потенциальный поставщик становится контрагентом (без рег. номера — 422 `E-TND-14`); невыбранные части заявки закрываются. Повтор — то же `{tender_id, status, documents: [{invitation_id, supplier, part_id, doc_type, doc_id, number}]}` |
| `GET tenders/<id>/delivery` | `{suppliers: [{invitation_id, supplier, stage, total, paid, shipment_share, documents, awards}]}`. Стадии: `awaiting_documents` → `awaiting_shipment_payment` (оплачено меньше доли «до отгрузки» схемы) → `in_delivery` → `partially_received` / `received` → `awaiting_final_payment` → `closed` (всё принято, счета «Закрыт»). Заменённый альтернативой документ — с `replaced_by` |
| `GET/POST tenders/<id>/receipts` | Приёмки / `{invitation_id, received_at, kind: goods\|works, lines: [{award_id, qty}], comment?, originals_at?, originals_to?}` — дата не позже сегодня, количество не больше остатка (422 `E-TND-13`), СМР — «Работы приняты», доставка — вместе с товаром. Дата приёмки и оригиналы уходят на счета поставщика (`bpp.set_acceptance`; у постоплаты после приёмки срок оплаты — от неё, 14 банковских дней по умолчанию) |
| `PATCH tenders/<id>/receipts/<rid>` | `{originals_at, originals_to}` — «Оригиналы переданы» |
| `POST tenders/<id>/close-remainder` | `{version, comment}` (≥ 10) — «Закрыть остаток» (S5-13, действие `close_remainder`): у частей, где выбрано меньше запрошенного, невыбранное в ЗЗ аннулируется в БЗО (`bpp.cancel_requests_from_tender`), резерв падает до документов. Документ части не согласован — 409 `E-STS-01` (`details.documents`); остатка нет — 409 |
| `POST tenders/<id>/receipts/<rid>/cancel` | `{comment}` (≥ 10) — отменить приёмку (количество — к остатку, отметка на счёте пересчитывается) |

Сканы закрывающих (`tender_waybill`, `tender_act`, `tender_vat_invoice`) и фото (`tender_photo`) — панель `/api/files/v1` владельца `tender.receipt`; закрывающие видят автор, ФД, БУХ и ГД (T-17), фото — все, кто видит тендер. Скан запрошенного БУХ типа сразу ложится на счёт (`bpp.attach_closing_docs`, D-13); тендер закрывается, когда все поставщики в `closed`.

**Стык с БЗО — `bpp.interface`** (мастер-план, §3.4; вызовы in-process, своих HTTP-ручек у стыка нет). Пакет B-1 (этап 1): `submit_request_from_tender` — ЗЗ `source="tender"` по паре «статья × вид» (в самом БЗО заперта замком T-07), `withdraw_requests_from_tender`, `cancel_requests_from_tender`, `release_to_plan`, `register_request_listener` (статус ЗЗ — в транзакции смены статуса), `budget_available`, `budget_articles`. Этап 5: `create_counterparty_from_prospect` (страна + рег. номер — без дубля), пакет B-2 — `create_documents_from_tender` (черновики счёта/договора по ключу передачи `tender_key` — повтор не дублирует; автор — закупщик), `documents_status` (статусы, оплаты по отметкам БУХ, `replaced_by` — замена альтернативой), `set_acceptance` (`received_at`, оригиналы; постоплата после приёмки — срок от неё), `attach_closing_docs` (только запрошенные БУХ типы у счёта «Ждёт закрывающих»), `register_document_listener` (смена статуса документа из тендера). Карточка договора отдаёт `source_tender`, карточка ЗЗ — `source`/`tender_number` (номер тендерной заявки) — экран показывает плашку «Создано из тендера → открыть». Карточка и реестр счёта отдают `source_tender`, `pay_after_receipt`, `postpay_days`, `received_at`, `originals_at`, `originals_to`, `awaiting_receipt`.

## `apps.payroll` — `/api/payroll/v1` («Начисления»)

Кадровые документы с деньгами, переданные кадрами в бухгалтерию (учёт по запросу финдиректора, [план](docs/plans/2026-11-20-hr-docs-accounting-plan.md), этап B): премии, командировки, а с этапа C — обучение (возмещение работнику — начисление, удержание при увольнении — `direction: deduction`; удержание из зарплаты не больше 50 % в месяц, ст. 115 ТК РК, — распределяет бухгалтер). Тенантная аппка, модуль прав `payroll`, под гейтом с рождения. Узел `payroll.items`: `view` — реестр, карточка, выгрузка; `edit` — отметки бухгалтера (`access/0033`: `bpp-buh` view+edit, `bpp-fd`, `hr-lead`, `hr-senior` — view). Область модуля «отдел» — только позиции сотрудников своего поддерева (по отделу из снимка). Передают и отзывают позиции кадры: `POST/DELETE /api/hr/v1/{bonuses|business-trips}/{id}/payroll` (раздел `apps.hr`).

| Ручка | Что делает |
|---|---|
| `GET items` | Реестр: `?status=handed\|accrued\|all` (по умолчанию `handed` — ждут начисления), `?month=ГГГГ-ММ`, `?purpose=bonus\|trip_advance\|…`, `?q=` (ФИО, заголовок, рег. номер, таб. номер). Ответ — `{items, total, truncated, totals: {count, accruals, deductions, without_amount, actual}, months: [{month, label, handed, accrued, handed_amount, accrued_amount}], can_edit}`; строк до 500, итоги — SQL по всему отбору, `months` — последние 24 месяца с позициями. Позиция — снимок на день передачи: `{id, source_doc, source_id, source_url, purpose, direction, employee_name, personnel_number, department_name, title, reg_number, amount (null — считает бухгалтерия), month, month_label, status, handed_over_*, accrued_*, actual_amount, report_date, settlable}` |
| `GET items/{id}` | Позиция и журнал `events: [{kind: handed_over\|withdrawn\|accrued\|unaccrued\|settled, at, actor_name, comment, data}]` |
| `GET items.xlsx` | Тот же отбор в xlsx: колонки, строка «Итого» (начисления; удержания и позиции без суммы — строками под таблицей), больше 10 000 строк — 422 |
| `POST items/accrue` | `{ids: [...]}` — отметить «начислено» пачкой, всё или ничего: уже отмеченная — 409, чужая область или отозванная — 404, документ-источник больше не утверждён или удалён в кадрах — 409 (`hr.interface.payroll_source_state`; у обучения, которое не согласуется, «утверждена» — существующая запись) |
| `POST items/{id}/unaccrue` | `{comment}` (от 3 символов) — снять отметку «начислено»; после этого кадры могут отозвать документ |
| `POST items/{id}/settle` | `{actual_amount, report_date}` — авансовый отчёт: только по командировке (`trip_advance`) и только после отметки о выплате аванса (иначе 409), дата не в будущем |

Интерфейс для кадров — `apps.payroll.interface`: `hand_over` (уже переданный и не отозванный по тому же поводу — 409), `withdraw` (начисленное — 409), `statuses(source_app, source_doc, ids)`, `source_ids(…, status)`. Отзыв мягкий: журнал остаётся, повторная передача — новая позиция.

## Django admin — `/django-admin/`

Replaces the old `sqladmin` aggregator. Standard Django admin, session +
login-form authenticated against the same `User` model (**not** the
`admin_session` JWT cookie — see Authentication above). Every domain's
`ModelAdmin` is wrapped in `htqweb.admin_gate.ServiceGatedAdminMixin`, so a
disabled app (`ServiceStatus.enabled=False`) disappears from the admin
index and its change/add/delete views 403 — the one exception is
`ServiceStatus` itself (`apps/core/admin.py`), reachable unconditionally so
disabling `core` can never lock an operator out of the only switch that
could re-enable it.

```
GET /django-admin/         → redirect to /django-admin/login/ if not authenticated, else the index
```

---

## Health checks

Two layers now — don't confuse them:

**Gateway (nginx, prod only):**
```
GET /health         → 200 {"status":"ok","gateway":"nginx"}        (static; doesn't touch Django)
GET /health/ready    → 200, or 503 {"status":"degraded","gateway":"nginx","upstream":"backend"}
                       (proxies to the backend's /api/core/v1/services/)
```

**Backend (Django, `apps/core`, mounted at the URL root — hit the backend's
own port directly, these are not under `/api/`):**
```
GET /health/               → 200 {"status":"ok","service":"backend","timestamp":"..."}
GET /health/ready/         → 200 {"status":"ok"} or 503 {"status":"unavailable"}  (checks DB with SELECT 1)
GET /api/core/v1/services/ → 200 {"services": {"users": true, "hr": true, ..., "conference": true}}
```
`/api/core/v1/services/` is what `docker-compose.yml`'s own healthcheck for
`backend-web` polls, and what nginx's `/health/ready` proxies to — it's the
more useful one operationally (per-domain enabled/disabled, not just "the
process is up").

---

## Internal conventions (replacing the old cross-service contract)

There is one process family now, not nine independently-deployed services —
most of what used to be a network contract between services is an
in-process Python contract instead.

| Concern              | Rule                                                              |
|------------------------|---------------------------------------------------------------------|
| **HTTP API**          | `htqweb.http.api_view` normalizes every response; errors are always `{"detail": ...}` (401/403/404/422/500/503), matching the old FastAPI envelope. |
| **Health**            | See above — gateway-level `/health`/`/health/ready` and Django-level `/health/`/`/health/ready/`/`/api/core/v1/services/` are different things. |
| **Request ID**        | Gateway emits `X-Request-ID`; `htqweb.middleware.request_id.RequestIDMiddleware` echoes/generates it and puts it on `request.request_id`. |
| **JWT validation**    | Every app decodes the JWT the same way, in-process (`htqweb/authn/jwt.py`), HS256, shared `JWT_SECRET`. No introspection, no S2S JWT anymore — the Django port explicitly dropped the old `SERVICE_JWT_SECRET`/`X-User-Id` service-to-service concept (see `apps/media_files/views.py`'s `_can_access_private` docstring). |
| **User context**      | `request.token.user_id` (int) is the source of truth for the calling user. |
| **Authorisation**     | Application routes: `api_view(module=, level=)` — the caller's roles in `apps.access`, counted in the request's company (see Authentication → Authorization). Platform-admin paths: `is_staff`/`is_superuser`/`is_admin` claims (`TokenPayload.is_elevated`) via `api_view(admin=True)` / `htqweb.authn.rbac.require_admin`, checked in addition to the module gate in the five gated apps (`hr`/`users`/`companies`/`access`/`tasks`); elsewhere `admin=True` is the only gate. |
| **Cross-app calls**   | A neighbour app is reached only through its `apps.<x>.interface` module — a plain Python function call, not HTTP. Every `interface.py` function starts with `require_service("<name>")`, so a disabled dependency degrades the same way an external call would (`ServiceDisabled` → 503 envelope), instead of a raw exception. |
| **Logging**           | structlog-style JSON to stdout → Promtail → Loki. |
| **Database**           | One Postgres database: shared apps in `public`, `TENANT_APPS` (`hr`, `tasks`, `contracts`, `signoff`) in one `co_<slug>` schema per company, chosen per request by `search_path` (`CompanyContextMiddleware`); group-wide read views in schema `holding`. One connection per app process (`CONN_MAX_AGE=0`, direct to `db:5432`, no PgBouncer in the request path). Table names are Django's own `<app_label>_<model>` default. |
| **Migrations**        | Plain Django `makemigrations`, `managed=True`, no Alembic. Applied in two steps: `manage.py migrate_shared` (shared apps — what container start runs) and `manage.py migrate_companies` (each company's schema, a separate rollout step) — never bare `migrate` once `tenancy_bootstrap` has moved the tenant apps out of `public`. |
| **Pub/Sub**            | Redis pub/sub survives for exactly one purpose now: bridging `apps.approvals`' SSE stream across the WSGI/ASGI process split (see the SSE section above). The old `user.upserted`/`user.deactivated` replication channels were dropped — neighbours call `apps.users.interface` directly instead of consuming an async replica. |
| **Worker queue**      | Celery, Redis broker. One `backend-worker` + one `backend-beat` for the whole platform (not one pair per domain anymore). Every task's first line is `require_service("<app>")`. |

---

## Rate limiting (nginx prod only)

| Zone            | Rate        | Applied to                                              | Burst |
|-------------------|-------------|------------------------------------------------------------|-------|
| `api_general`     | 30 req/s    | `/api/` (catch-all), `/api/media/`                          | 20    |
| `api_public`      | 10 req/min  | `/api/hr/v1/public/`                                        | 5     |
| `media_upload`    | 5 req/s     | `POST /api/media/v1/files/`                                  | 10    |
| `websocket`       | 10 req/s    | `/ws/sfu/` (burst 5), `/ws/` (burst 20)                       | 5–20  |
| `api_auth`        | 5 req/min   | `/api/users/v1/token`, `token/refresh`, `register` (exact-match, both spellings) | 2     |
| `tender_portal`   | 60 req/min  | `^~ /api/tender/v1/supplier/` (429; token masked in the access log, `X-Frame-Options DENY`, `Referrer-Policy no-referrer`, 21M body) | 30    |

`/api/email/v1/webhooks/` is explicitly exempt from rate limiting (webhook
senders retry aggressively; false-positive 429s would just cause more
retries). Vite dev proxy doesn't enforce rate limits at all.

---

## Error responses

Same envelope as the FastAPI generation — `htqweb.http.api_view` was built
to match it byte-for-byte so the frontend's error handling didn't need to
change:

```json
{ "detail": "human-readable message" }
```

| Status | Meaning                                                           |
|----------|---------------------------------------------------------------------|
| 400      | Validation / malformed request (`SuspiciousOperation`)               |
| 401      | Missing or invalid JWT                                               |
| 403      | Authenticated but not authorised (e.g. non-admin on admin route, module level below the route's, token `company` claim ≠ the request's company), or `django-admin` `PermissionDenied` |
| 404      | Resource (or route) not found — see the routing table above; also `{"detail": "Компания не найдена"}` from `CompanyContextMiddleware` for a request to an unknown company's host, from `django-admin` on an archived company's host, or from `api_view` for anyone but a superuser reading an archived company (see the archive spec) |
| 409      | Conflict (e.g. duplicate email on register)                          |
| 422      | Pydantic validation error (`body=` schema on `api_view`)              |
| 429      | `POST users/v1/token/` — блокировка входа, `{"detail","code":"E-AUTH-LOCKED","fields":[]}` + заголовок `Retry-After` (секунды); также лимит nginx на выдачу токена (`limit_req_status 429` только в `location` токена, тело пустое/nginx; остальные зоны по-прежнему отвечают 503) |
| 500      | Unhandled exception — `api_view` catches everything and logs it       |
| 503      | A dependency's `ServiceStatus` is disabled (`{"detail","code":"service_disabled","service"}`), or upstream unhealthy at the gateway |

---

## `apps.core` — `/api/admin/v1/infrastructure` (admin only)

Порт снесённого admin-сервиса: страница «Инфраструктура» в профиле
администратора. Живёт в `apps.core`, потому что описывает платформу целиком,
а не какой-то один домен; маршруты объявлены в
[apps/core/urls.py](backend/apps/core/urls.py) полностью, вместе с префиксом —
у аппки нет `API_PREFIX`, она смонтирована в корень.

**Все роуты — `api_view(auth="jwt", admin=True)`.** Ослаблять гейт нельзя ни на
одном, включая health-check'и: они раскрывают внутреннюю топологию, а обзор
отдаёт (замаскированные) пароли инфраструктуры. Ответы идут с
`Cache-Control: no-store`.

| Method | Path | Notes |
|---|---|---|
| GET  | `/infrastructure/` | Обзор; секреты замаскированы |
| POST | `/infrastructure/credentials/reveal` | Раскрыть секреты по паролю админа. `admin=True` проверяется ВРУЧНУЮ, а не декоратором: гейт ответил бы 403 раньше, чем сработал бы rate-limit, а это единственный роут, куда подбирают пароль. Порядок: админство → лимит → пароль |
| GET  | `/infrastructure/audit/reveals` | Журнал раскрытий |
| GET  | `/infrastructure/health-check` | Проверить всё |
| GET  | `/infrastructure/health-history` | История проверок |
| POST | `/infrastructure/<resource_id>/health-check` | Проверить один ресурс |
| GET  | `/infrastructure/targets` | Состояние скрейп-таргетов Prometheus |

Каждый путь зарегистрирован в двух написаниях — со слешем и без
(`APPEND_SLASH = False`), потому что фронт зовёт их и так, и так.

⚠️ **`/infrastructure/targets` существует именно потому, что `/prometheus/` наружу
НЕ проксируется.** У Prometheus нет собственной авторизации, поэтому открытый
`location` отдал бы его UI и API любому. Виджет мониторинга раньше ходил прямо в
`/prometheus/api/v1/targets` и работал только под dev-прокси Vite, а в проде
показывал ошибку всегда. Теперь запрос делает сервер по внутренней сети, а
наружу он закрыт тем же admin-гейтом. Ответ — `{"targets": [...]}` с полями
`labels`, `health`, `lastScrape`, `lastScrapeDuration`, `lastError`;
`discoveredLabels` из ответа Prometheus вырезаны — это внутренняя топология.
Недоступный Prometheus даёт **503**, а не 500: это отказ соседа, а не ошибка
платформы.

---

## Browser cache pitfalls

1. **HSTS sticky after dev TLS** — see the box at the top of this file.
2. **Service Workers** — none registered today, but if you saw stale data
   after an asset update: DevTools → Application → Service Workers →
   *Unregister*, then hard reload (Ctrl+Shift+R).
3. **JWT in localStorage** — kept under `htq_access` / `htq_refresh`.
   On 401 the client tries `POST /api/users/v1/token/refresh/` once; if
   that also 401s, the storage is cleared and the user is redirected to
   `/login`.
4. **Stale Vite bundle** — Vite invalidates ESM modules on file save;
   if HMR is silent, hard reload.
