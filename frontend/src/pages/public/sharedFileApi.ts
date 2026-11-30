/**
 * Запросы страницы ссылки на файл отдела `/s/f/<token>` (спека волны 2,
 * §2.6 п.1, п.6).
 *
 * Свой `fetch`, а не общий клиент: его перехватчик печатает адрес запроса — с
 * токеном в пути — и на 401 после неудачного обновления разлогинивает и уводит
 * на `/login`. Получатель ссылки «любому» со старой сессией иначе не увидел бы
 * файл. Из клиента берётся только обмен токена — одна общая попытка, при
 * неудаче исключение, хранилище не чистится.
 *
 * Ни одна функция не пишет путь с токеном ни в консоль, ни в телеметрию.
 */
import i18next from 'i18next';

import { refreshAccessToken } from '@/api/client';
import { PreviewLinkError } from '@/components/files/FilePreview';
import { getAccessToken } from '@/lib/auth/profileStorage';
import type { SharedFileOpenResponse } from '@/types/fileManager';

export type SharedLinkMode = 'inline' | 'attachment';

export interface SharedFileResult {
  status: number;
  data?: SharedFileOpenResponse;
  retryAfter?: number;
}

/** Каким путём пришёл ответ: по JWT или анонимно. */
export type SharedLinkVia = 'jwt' | 'anon';

export interface SharedOpenResult extends SharedFileResult {
  via: SharedLinkVia;
}

const base = (import.meta.env.VITE_API_BASE_URL ?? '/api').toString().replace(/\/+$/, '');

function linkUrl(kind: 'shared-files' | 'public/files', token: string, mode: SharedLinkMode): string {
  return `${base}/hr/v1/${kind}/${encodeURIComponent(token)}?mode=${mode}`;
}

function isJson(res: Response): boolean {
  return (res.headers?.get?.('Content-Type') ?? '').toLowerCase().includes('application/json');
}

async function request(url: string, headers?: Record<string, string>): Promise<SharedFileResult> {
  let res: Response;
  try {
    res = await fetch(url, {
      ...(headers ? { headers } : {}),
      credentials: 'omit',
      cache: 'no-store',
      referrerPolicy: 'no-referrer',
    });
  } catch {
    // Сеть: тот же исход, что 5xx — «Не удалось открыть ссылку».
    return { status: 0 };
  }
  const result: SharedFileResult = { status: res.status };
  const retryAfter = (res.headers?.get?.('Retry-After') ?? '').trim();
  if (/^\d+$/.test(retryAfter) && Number(retryAfter) >= 1) result.retryAfter = Number(retryAfter);
  // Тело читается только у удачного JSON-ответа: 429 шлюза — HTML-страница.
  if (res.status === 200 && isJson(res)) {
    try {
      result.data = (await res.json()) as SharedFileOpenResponse;
    } catch {
      return { status: 0 };
    }
  }
  return result;
}

export function fetchSharedFileByToken(token: string, mode: SharedLinkMode, accessToken: string): Promise<SharedFileResult> {
  return request(linkUrl('shared-files', token, mode), { Authorization: `Bearer ${accessToken}` });
}

export function fetchPublicSharedFile(token: string, mode: SharedLinkMode): Promise<SharedFileResult> {
  return request(linkUrl('public/files', token, mode));
}

/** Удачный путь на время жизни страницы (ключ — токен ссылки). */
const rememberedPath = new Map<string, SharedLinkVia>();

/** Страница уходит — путь забывается: следующий показ решает заново. */
export function forgetSharedLinkPath(token: string): void {
  rememberedPath.delete(token);
}

async function anonymous(token: string, mode: SharedLinkMode): Promise<SharedOpenResult> {
  rememberedPath.set(token, 'anon');
  return { ...(await fetchPublicSharedFile(token, mode)), via: 'anon' };
}

/**
 * Порядок запросов §2.6 п.6. Access-токен берётся на каждый вызов: его мог
 * обновить соседний запрос. 401 — одно обновление токена и повтор по JWT; не
 * вышло или снова 401/403 — анонимный запрос, и путь становится анонимным.
 * 403 (токен другой компании) — сразу анонимный. 404 JWT анонимно не
 * повторяется. Не больше трёх запросов на вызов.
 */
export async function openSharedLink(token: string, mode: SharedLinkMode): Promise<SharedOpenResult> {
  const access = rememberedPath.get(token) === 'anon' ? null : getAccessToken();
  if (!access) {
    const result = { ...(await fetchPublicSharedFile(token, mode)), via: 'anon' as const };
    if (result.status === 200) rememberedPath.set(token, 'anon');
    return result;
  }

  const first = await fetchSharedFileByToken(token, mode, access);
  if (first.status === 403) return anonymous(token, mode);
  if (first.status !== 401) {
    if (first.status === 200) rememberedPath.set(token, 'jwt');
    return { ...first, via: 'jwt' };
  }

  let fresh: string | null = null;
  try {
    fresh = await refreshAccessToken();
  } catch {
    fresh = null;
  }
  if (!fresh) return anonymous(token, mode);

  const retried = await fetchSharedFileByToken(token, mode, fresh);
  if (retried.status === 401 || retried.status === 403) return anonymous(token, mode);
  if (retried.status === 200) rememberedPath.set(token, 'jwt');
  return { ...retried, via: 'jwt' };
}

/** Текст отказа для человека и можно ли повторить (§2.6 п.6). */
export function sharedLinkFailure(result: SharedFileResult): { message: string; retryable: boolean } {
  if (result.status === 404) {
    return {
      message: i18next.t(
        'files.sharedPage.notFound',
        'Ссылка не работает: её отозвали, срок истёк или она только для сотрудников',
      ),
      retryable: false,
    };
  }
  if (result.status === 429) {
    return {
      message: result.retryAfter
        ? i18next.t('files.sharedPage.rateLimitedSeconds', {
          seconds: result.retryAfter,
          defaultValue: 'Слишком много запросов. Повторите через {{seconds}} с.',
        })
        : i18next.t('files.sharedPage.rateLimitedMinute', 'Слишком много запросов. Повторите через минуту.'),
      retryable: true,
    };
  }
  return { message: i18next.t('files.sharedPage.failed', 'Не удалось открыть ссылку'), retryable: true };
}

/** `loadLink` предпросмотра на странице ссылки: «Скачать» и повтор плеера. */
export function sharedLoadLink(token: string): (mode: SharedLinkMode) => Promise<{ url: string; expires_at: string }> {
  return (mode) => openSharedLink(token, mode).then((result) => {
    if (result.status === 200 && result.data?.link) return result.data.link;
    const { message, retryable } = sharedLinkFailure(result);
    throw new PreviewLinkError(message, retryable);
  });
}
