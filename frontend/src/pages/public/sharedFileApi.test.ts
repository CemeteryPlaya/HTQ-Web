/**
 * Запросы страницы ссылки на файл отдела (спека волны 2, §2.6 п.1, п.6;
 * AC-15, AC-21, AC-28, AC-29). Свой `fetch`, мимо перехватчика общего клиента:
 * старая сессия не уводит получателя на `/login`.
 *
 * Модуль грузится заново в каждом тесте (`vi.resetModules` + динамический
 * импорт): база API вычисляется при загрузке, а запомненный путь живёт, пока
 * жив модуль.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  getAccessToken: vi.fn<() => string | null>(),
  clearAuthStorage: vi.fn(),
  refreshAccessToken: vi.fn<() => Promise<string>>(),
}));

vi.mock('@/lib/auth/profileStorage', () => ({
  getAccessToken: mocks.getAccessToken,
  clearAuthStorage: mocks.clearAuthStorage,
}));
vi.mock('@/api/client', () => ({ refreshAccessToken: mocks.refreshAccessToken }));

const fetchMock = vi.fn();
const TOKEN = 'tok_ABC-123';

const OPEN_OK = {
  file: { name: 'Приказ.pdf', mime_type: 'application/pdf', extension: 'pdf', file_size: 10 },
  expires_at: '2026-12-07T10:00:00Z',
  audience: 'anyone',
  shared_by_name: 'Руслан Амиров',
  link: { url: 'https://files/1?sig=1', expires_at: '2026-11-30T10:05:00Z' },
};

function reply(status: number, body?: unknown, headers: Record<string, string> = {}) {
  const isJson = body !== undefined && typeof body !== 'string';
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: new Headers({ ...(isJson ? { 'Content-Type': 'application/json' } : { 'Content-Type': 'text/html' }), ...headers }),
    json: vi.fn(async () => {
      if (!isJson) throw new SyntaxError('Unexpected token <');
      return body;
    }),
  };
}

type Api = typeof import('./sharedFileApi');

async function load(): Promise<Api> {
  vi.resetModules();
  return import('./sharedFileApi');
}

const isJwt = (call: unknown[]) => String(call[0]).includes('/hr/v1/shared-files/');
const isAnon = (call: unknown[]) => String(call[0]).includes('/hr/v1/public/files/');
const authOf = (call: unknown[]) => ((call[1] as RequestInit).headers as Record<string, string> | undefined)?.Authorization;

const hrefBefore = window.location.href;

beforeEach(() => {
  fetchMock.mockReset();
  mocks.getAccessToken.mockReset();
  mocks.clearAuthStorage.mockReset();
  mocks.refreshAccessToken.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.resetModules();
  expect(mocks.clearAuthStorage).not.toHaveBeenCalled();
  expect(window.location.href).toBe(hrefBefore);
});

describe('openSharedLink — старая сессия', () => {
  it('401 и неудачный refresh — один анонимный запрос, хранилище цело', async () => {
    localStorage.setItem('access', 'old-access');
    mocks.getAccessToken.mockReturnValue('old-access');
    mocks.refreshAccessToken.mockRejectedValue(new Error('refresh failed'));
    fetchMock.mockResolvedValueOnce(reply(401, { detail: 'Not authenticated' }));
    fetchMock.mockResolvedValueOnce(reply(200, { ...OPEN_OK, shared_by_name: undefined, company_name: 'HTQ' }));
    const mod = await load();

    const result = await mod.openSharedLink(TOKEN, 'inline');
    expect(result.status).toBe(200);
    expect(result.data?.company_name).toBe('HTQ');
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(isJwt(fetchMock.mock.calls[0])).toBe(true);
    expect(isAnon(fetchMock.mock.calls[1])).toBe(true);
    expect(authOf(fetchMock.mock.calls[1])).toBeUndefined();
    expect(mocks.refreshAccessToken).toHaveBeenCalledTimes(1);
    expect(localStorage.getItem('access')).toBe('old-access');
    localStorage.removeItem('access');
  });

  it('401 и удачный refresh — повтор JWT с новым токеном', async () => {
    mocks.getAccessToken.mockReturnValue('old-access');
    mocks.refreshAccessToken.mockResolvedValue('new-access');
    fetchMock.mockResolvedValueOnce(reply(401, { detail: 'Not authenticated' }));
    fetchMock.mockResolvedValueOnce(reply(200, OPEN_OK));
    const mod = await load();

    const result = await mod.openSharedLink(TOKEN, 'inline');
    expect(result.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls.every(isJwt)).toBe(true);
    expect(authOf(fetchMock.mock.calls[0])).toBe('Bearer old-access');
    expect(authOf(fetchMock.mock.calls[1])).toBe('Bearer new-access');
  });

  it('403 — анонимный без refresh', async () => {
    mocks.getAccessToken.mockReturnValue('other-company');
    fetchMock.mockResolvedValueOnce(reply(403, { detail: 'Forbidden' }));
    fetchMock.mockResolvedValueOnce(reply(200, OPEN_OK));
    const mod = await load();

    const result = await mod.openSharedLink(TOKEN, 'inline');
    expect(result.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(isAnon(fetchMock.mock.calls[1])).toBe(true);
    expect(mocks.refreshAccessToken).not.toHaveBeenCalled();
  });

  it('без токена — только анонимный запрос', async () => {
    mocks.getAccessToken.mockReturnValue(null);
    fetchMock.mockResolvedValueOnce(reply(200, OPEN_OK));
    const mod = await load();
    await mod.openSharedLink(TOKEN, 'inline');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(isAnon(fetchMock.mock.calls[0])).toBe(true);
  });
});

describe('fetch — опции и база', () => {
  it('опции fetch, база из VITE_API_BASE_URL', async () => {
    vi.stubEnv('VITE_API_BASE_URL', 'https://api.example/base/');
    fetchMock.mockResolvedValue(reply(200, OPEN_OK));
    const mod = await load();

    await mod.fetchPublicSharedFile('t/x', 'inline');
    await mod.fetchSharedFileByToken('t', 'attachment', 'acc');
    const [publicUrl, publicInit] = fetchMock.mock.calls[0];
    const [jwtUrl, jwtInit] = fetchMock.mock.calls[1];
    expect(publicUrl).toBe('https://api.example/base/hr/v1/public/files/t%2Fx?mode=inline');
    expect(jwtUrl).toBe('https://api.example/base/hr/v1/shared-files/t?mode=attachment');
    for (const init of [publicInit, jwtInit] as RequestInit[]) {
      expect(init).toMatchObject({ credentials: 'omit', cache: 'no-store', referrerPolicy: 'no-referrer' });
    }
    expect((jwtInit as RequestInit).headers).toEqual({ Authorization: 'Bearer acc' });
    expect((publicInit as RequestInit).headers).toBeUndefined();
  });

  it('без переменной — /api/hr/v1/', async () => {
    vi.stubEnv('VITE_API_BASE_URL', undefined);
    fetchMock.mockResolvedValue(reply(200, OPEN_OK));
    const mod = await load();
    await mod.fetchPublicSharedFile('t', 'inline');
    expect(fetchMock.mock.calls[0][0]).toBe('/api/hr/v1/public/files/t?mode=inline');
  });

  it('по исходнику: только refreshAccessToken из клиента, без console. и литерала пути', () => {
    const HERE = path.dirname(fileURLToPath(import.meta.url));
    const source = fs.readFileSync(path.join(HERE, 'sharedFileApi.ts'), 'utf-8');
    const clientImports = [...source.matchAll(/import\s+([^;]+?)\s+from\s+['"]@\/api\/client['"]/g)].map((m) => m[1]);
    expect(clientImports).toEqual(['{ refreshAccessToken }']);
    expect(source).not.toContain('console.');
    expect(source).not.toContain('/api/hr/v1/');
    expect(source).toContain("credentials: 'omit'");
    expect(source).toContain("cache: 'no-store'");
    expect(source).toContain("referrerPolicy: 'no-referrer'");
  });

  it('тело не JSON не разбирается, Retry-After читается', async () => {
    fetchMock.mockResolvedValueOnce(reply(429, '<html>Too Many</html>'));
    fetchMock.mockResolvedValueOnce(reply(429, { detail: 'x', code: 'rate_limited' }, { 'Retry-After': '42' }));
    const mod = await load();
    const html = await mod.fetchPublicSharedFile('t', 'inline');
    expect(html).toEqual({ status: 429 });
    const json = await mod.fetchPublicSharedFile('t', 'inline');
    expect(json.status).toBe(429);
    expect(json.retryAfter).toBe(42);
  });
});

describe('sharedLoadLink — повторная выдача', () => {
  it('sharedLoadLink: 404, 429 с Retry-After, 429 text/html — PreviewLinkError', async () => {
    mocks.getAccessToken.mockReturnValue(null);
    const mod = await load();
    const { PreviewLinkError } = await import('@/components/files/FilePreview');
    const loadLink = mod.sharedLoadLink(TOKEN);

    fetchMock.mockResolvedValueOnce(reply(200, OPEN_OK));
    await expect(loadLink('attachment')).resolves.toEqual(OPEN_OK.link);

    fetchMock.mockResolvedValueOnce(reply(404, { detail: 'Link not found' }));
    const notFound = await loadLink('attachment').catch((e: unknown) => e);
    expect(notFound).toBeInstanceOf(PreviewLinkError);
    expect((notFound as InstanceType<typeof PreviewLinkError>).message).toMatch(/^Ссылка не работает/);
    expect((notFound as InstanceType<typeof PreviewLinkError>).retryable).toBe(false);

    fetchMock.mockResolvedValueOnce(reply(429, { detail: 'x' }, { 'Retry-After': '30' }));
    const limited = await loadLink('attachment').catch((e: unknown) => e);
    expect(limited).toBeInstanceOf(PreviewLinkError);
    expect((limited as Error).message).toBe('Слишком много запросов. Повторите через 30 с.');
    expect((limited as InstanceType<typeof PreviewLinkError>).retryable).toBe(true);

    fetchMock.mockResolvedValueOnce(reply(429, '<html>gateway</html>'));
    const gateway = await loadLink('inline').catch((e: unknown) => e);
    expect(gateway).toBeInstanceOf(PreviewLinkError);
    expect((gateway as Error).message).toBe('Слишком много запросов. Повторите через минуту.');

    fetchMock.mockResolvedValueOnce(reply(500, '<html>oops</html>'));
    const failed = await loadLink('inline').catch((e: unknown) => e);
    expect((failed as Error).message).toBe('Не удалось открыть ссылку');
    expect((failed as InstanceType<typeof PreviewLinkError>).retryable).toBe(true);
  });

  it('404 JWT при показе — без анонимного повтора', async () => {
    mocks.getAccessToken.mockReturnValue('acc');
    fetchMock.mockResolvedValueOnce(reply(404, { detail: 'Link not found' }));
    const mod = await load();
    const result = await mod.openSharedLink(TOKEN, 'inline');
    expect(result.status).toBe(404);
    expect(result.via).toBe('jwt');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe('запомненный JWT-путь', () => {
  it('запомненный JWT-путь: новый токен, 401→refresh, 401→аноним, повтор снова 401, токен пропал', async () => {
    mocks.getAccessToken.mockReturnValue('t1');
    fetchMock.mockResolvedValueOnce(reply(200, OPEN_OK));
    const mod = await load();
    await mod.openSharedLink(TOKEN, 'inline');

    // Новый токен в хранилище — «Скачать» идёт с ним.
    mocks.getAccessToken.mockReturnValue('t2');
    fetchMock.mockResolvedValueOnce(reply(200, OPEN_OK));
    await mod.openSharedLink(TOKEN, 'attachment');
    expect(authOf(fetchMock.mock.calls[1])).toBe('Bearer t2');

    // 401 → refresh удался → повтор JWT → 200, анонимного нет.
    fetchMock.mockClear();
    mocks.refreshAccessToken.mockResolvedValueOnce('t3');
    fetchMock.mockResolvedValueOnce(reply(401, { detail: 'Not authenticated' }));
    fetchMock.mockResolvedValueOnce(reply(200, OPEN_OK));
    await mod.openSharedLink(TOKEN, 'attachment');
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls.every(isJwt)).toBe(true);
    expect(authOf(fetchMock.mock.calls[1])).toBe('Bearer t3');

    // 401, refresh удался, повтор снова 401 → анонимный: три запроса.
    fetchMock.mockClear();
    mocks.refreshAccessToken.mockResolvedValueOnce('t4');
    fetchMock.mockResolvedValueOnce(reply(401, {}));
    fetchMock.mockResolvedValueOnce(reply(401, {}));
    fetchMock.mockResolvedValueOnce(reply(200, OPEN_OK));
    await mod.openSharedLink(TOKEN, 'inline');
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(isAnon(fetchMock.mock.calls[2])).toBe(true);

    // Путь стал анонимным: следующий вызов — сразу аноним, без refresh.
    fetchMock.mockClear();
    mocks.refreshAccessToken.mockClear();
    fetchMock.mockResolvedValueOnce(reply(200, OPEN_OK));
    await mod.openSharedLink(TOKEN, 'inline');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(isAnon(fetchMock.mock.calls[0])).toBe(true);
    expect(mocks.refreshAccessToken).not.toHaveBeenCalled();
  });

  it('401 и refresh бросает — аноним, следующий вызов сразу аноним', async () => {
    mocks.getAccessToken.mockReturnValue('t1');
    fetchMock.mockResolvedValueOnce(reply(200, OPEN_OK));
    const mod = await load();
    await mod.openSharedLink(TOKEN, 'inline');

    fetchMock.mockClear();
    mocks.refreshAccessToken.mockRejectedValueOnce(new Error('expired'));
    fetchMock.mockResolvedValueOnce(reply(401, {}));
    fetchMock.mockResolvedValueOnce(reply(200, OPEN_OK));
    await mod.openSharedLink(TOKEN, 'attachment');
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(isAnon(fetchMock.mock.calls[1])).toBe(true);

    fetchMock.mockClear();
    fetchMock.mockResolvedValueOnce(reply(200, OPEN_OK));
    await mod.openSharedLink(TOKEN, 'inline');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(isAnon(fetchMock.mock.calls[0])).toBe(true);
    expect(mocks.refreshAccessToken).toHaveBeenCalledTimes(1);
  });

  it('токен пропал после показа — «Скачать» сразу анонимный', async () => {
    mocks.getAccessToken.mockReturnValue('t1');
    fetchMock.mockResolvedValueOnce(reply(200, OPEN_OK));
    const mod = await load();
    await mod.openSharedLink(TOKEN, 'inline');

    mocks.getAccessToken.mockReturnValue(null);
    fetchMock.mockResolvedValueOnce(reply(200, OPEN_OK));
    await mod.openSharedLink(TOKEN, 'attachment');
    expect(isAnon(fetchMock.mock.calls[1])).toBe(true);
    expect(mocks.refreshAccessToken).not.toHaveBeenCalled();
  });
});
