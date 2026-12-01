/**
 * lib/telemetry.ts
 *
 * Клиентская телеметрия для пред-деплойного состояния.
 *
 * - `reportClientError` — шлёт fatal errors в backend (`/api/users/v1/client-errors`).
 *   Вызывается из React ErrorBoundary + глобальных обработчиков window.onerror и
 *   unhandledrejection.
 * - `logUserAction` — шлёт аудит user-action событий (login/logout/create/update/delete)
 *   в backend (`/api/users/v1/client-events`). Уровень — info, используется для
 *   построения графиков в Loki.
 *
 * Обе функции ничего не делают при неуспехе fetch (не ломаем UX). Они используют
 * `keepalive: true`, так что отправляются даже если страница уходит (unload/reload).
 */

const CLIENT_ERRORS_ENDPOINT = '/api/users/v1/client-errors';
const CLIENT_EVENTS_ENDPOINT = '/api/users/v1/client-events';

export interface ClientErrorReport {
  message: string;
  stack?: string;
  componentStack?: string;
  url?: string;
  userAgent?: string;
  userId?: number;
  timestamp?: string;
}

export interface UserAction {
  action: string; // "login_success", "logout", "employee_create", "task_transition", ...
  resource?: string;
  resourceId?: string | number;
  meta?: Record<string, unknown>;
}

/**
 * Секрет в пути — токен ссылки: адрес страницы и текст ошибки уходят в логи
 * бэкенда, поэтому сегмент токена заменяется на `***` (то же правило, что
 * `htqweb/logmask.py` на сервере). Сегменты-секреты — после шести префиксов:
 * `/supplier/` (портал поставщика тендера), `/s/f/` (страница ссылки на файл
 * отдела), `/shared-files/` и `/public/files/` (её ручки),
 * `/tasks/automation/shared/` (страница общего шаблона автоматизации) и
 * `/automation-templates/shared/` (её ручки; хвост `/copy` остаётся виден).
 * Маска — и в консоли общего клиента (`api/client.ts`).
 */
const SECRET_SEGMENT = /(\/(?:supplier|s\/f|shared-files|public\/files|tasks\/automation\/shared|automation-templates\/shared)\/)[^/?#\s"']+/g;

export function maskSecretUrl(url: string): string {
  return url.replace(SECRET_SEGMENT, '$1***');
}

function safeAuthHeader(): Record<string, string> {
  try {
    // Token key matches ACCESS_TOKEN_KEY in lib/auth/profileStorage.ts
    const token = localStorage.getItem('access');
    return token ? { Authorization: `Bearer ${token}` } : {};
  } catch {
    return {};
  }
}

async function post(endpoint: string, payload: Record<string, unknown>): Promise<void> {
  try {
    await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...safeAuthHeader(),
      },
      body: JSON.stringify(typeof payload.url === 'string'
        ? { ...payload, url: maskSecretUrl(payload.url) } : payload),
      credentials: 'include',
      keepalive: true,
    });
  } catch {
    // Не ломаем UX если backend недоступен.
  }
}

export function reportClientError(err: ClientErrorReport): void {
  // Текст ошибки `fetch` и стек могут нести адрес запроса — с токеном в пути.
  void post(CLIENT_ERRORS_ENDPOINT, {
    ...err,
    message: maskSecretUrl(String(err.message ?? '')),
    ...(typeof err.stack === 'string' ? { stack: maskSecretUrl(err.stack) } : {}),
    url: err.url ?? window.location.href,
    userAgent: err.userAgent ?? navigator.userAgent,
    timestamp: err.timestamp ?? new Date().toISOString(),
  });
}

export function logUserAction(evt: UserAction): void {
  void post(CLIENT_EVENTS_ENDPOINT, {
    ...evt,
    url: window.location.href,
    userAgent: navigator.userAgent,
    timestamp: new Date().toISOString(),
  });
}

/**
 * Хук глобальных обработчиков. Вызвать один раз в main.tsx при старте приложения.
 */
export function installGlobalErrorHandlers(): void {
  if (typeof window === 'undefined') return;

  window.addEventListener('error', (e: ErrorEvent) => {
    // Не логируем ошибки загрузки статики (404 на favicon и т.п.): у них error === null
    if (!e.error && !e.message) return;
    reportClientError({
      message: e.message || String(e.error),
      stack: e.error?.stack,
      url: window.location.href,
    });
  });

  window.addEventListener('unhandledrejection', (e: PromiseRejectionEvent) => {
    const reason = e.reason;
    reportClientError({
      message:
        typeof reason === 'string'
          ? reason
          : reason?.message ?? String(reason ?? 'unhandledrejection'),
      stack: reason?.stack,
      url: window.location.href,
    });
  });
}
