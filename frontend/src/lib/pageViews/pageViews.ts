/**
 * Статистика открытий страниц (волна 6, п.4; спека
 * docs/plans/2026-12-07-review-fixes-wave6-spec.md §2.4).
 *
 * Наружу уходит только ШАБЛОН маршрута из `PAGE_ROUTES` (`/tasks/:id`), не
 * адрес: ни значений параметров, ни `?…`, ни `#…`. Отправка — свой `fetch`
 * с `keepalive` и JWT в `Authorization`, мимо общего клиента `api/client.ts`:
 * тот на 401 уводит на `/login`, а на 5xx печатает адрес в консоль — для
 * фоновой статистики это недопустимо. Ошибки не видит никто.
 *
 * Шаблон, открытый до появления access-токена (вход на голом домене →
 * поддомен, токен достаёт `RequireAuth` позже), ждёт в памяти модуля и
 * уходит один раз через `flushPendingPageView`, когда токен появится.
 */
import { matchRoutes } from 'react-router-dom';

import { companyFromHost } from '@/lib/auth/companySwitch';
import { getAccessToken } from '@/lib/auth/profileStorage';

import { PAGE_ROUTES } from './pageRoutes';

/** Единственное место адреса ручки в `src/` (сторож — pageViews.test.ts). */
const PAGE_VIEWS_ENDPOINT = '/api/users/v1/page-views';
/** Повтор того же шаблона за это время не отправляется. */
const DEDUP_MS = 5000;
const ROUTE_OBJECTS = PAGE_ROUTES.map((path) => ({ path }));

/** Шаблон → момент последней настоящей отправки. Только память модуля. */
const lastSent = new Map<string, number>();
/** Шаблон, открытый без токена; уходит, когда токен появится. */
let pendingRoute: string | null = null;

/** Шаблон страницы для `pathname` или `null`, если это не рабочая страница. */
export function pageRouteFor(pathname: string): string | null {
  const matches = matchRoutes(ROUTE_OBJECTS, pathname);
  return matches?.[0]?.route.path ?? null;
}

/** Отсев повтора: окно — от последней отправки, пропуск его не продлевает. */
export function shouldSend(route: string, now: number): boolean {
  const last = lastSent.get(route);
  if (last !== undefined && now - last < DEDUP_MS) return false;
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

/** Проверки строго по порядку: шаблон → компания хоста → токен → отсев → отправка. */
export function trackPageView(pathname: string, now = Date.now()): void {
  const route = pageRouteFor(pathname);
  if (!route) {
    pendingRoute = null;
    return;
  }
  if (companyFromHost(window.location.host) === null) return;
  if (!getAccessToken()) {
    pendingRoute = route;
    return;
  }
  // Отсеянный переход ждущий не трогает (план, У-3).
  if (!shouldSend(route, now)) return;
  pendingRoute = null;
  sendPageView(route);
}

/** Отправить ждущий шаблон, если токен и компания хоста уже есть. */
export function flushPendingPageView(now = Date.now()): void {
  if (!pendingRoute || companyFromHost(window.location.host) === null || !getAccessToken()) return;
  const route = pendingRoute;
  pendingRoute = null;
  if (shouldSend(route, now)) sendPageView(route);
}

/** Только для тестов: очищает память отсева и ждущий шаблон. */
export function resetPageViewDedup(): void {
  lastSent.clear();
  pendingRoute = null;
}
