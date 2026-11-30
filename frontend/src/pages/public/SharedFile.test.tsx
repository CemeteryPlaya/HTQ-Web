/**
 * Страница ссылки на файл отдела `/s/f/:token` (спека волны 2, §2.6 п.6;
 * AC-13…AC-19, AC-24, AC-28, AC-29). Общий клиент `@/api/client` замокан
 * целиком: страница не должна ходить через него вовсе.
 */
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { protectedRoutes, publicRoutes } from '@/app/routing/routeDefinitions';
import { uiStyleFor } from '@/lib/ux/uiStyle';

import SharedFile from './SharedFile';

const mocks = vi.hoisted(() => ({
  client: { get: vi.fn(), post: vi.fn(), request: vi.fn(), patch: vi.fn(), delete: vi.fn() },
  refreshAccessToken: vi.fn<() => Promise<string>>(),
  getAccessToken: vi.fn<() => string | null>(),
  clearAuthStorage: vi.fn(),
  downloadFileUrl: vi.fn(),
  toast: vi.fn(),
  reportApiError: vi.fn(),
}));

vi.mock('@/api/client', () => ({ default: mocks.client, refreshAccessToken: mocks.refreshAccessToken }));
vi.mock('@/lib/auth/profileStorage', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/auth/profileStorage')>()),
  getAccessToken: mocks.getAccessToken,
  clearAuthStorage: mocks.clearAuthStorage,
}));
vi.mock('@/api/fileManager', () => ({ downloadFileUrl: mocks.downloadFileUrl }));
vi.mock('@/hooks/use-toast', () => ({
  useToast: () => ({ toast: mocks.toast, dismiss: vi.fn(), toasts: [] }),
  toast: mocks.toast,
}));
vi.mock('@/lib/apiError', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/apiError')>()),
  reportApiError: mocks.reportApiError,
}));

const fetchMock = vi.fn();
let tokenSeq = 0;

function okBody(over: Record<string, unknown> = {}) {
  return {
    file: { name: 'Схема.png', mime_type: 'image/png', extension: 'png', file_size: 2048 },
    expires_at: '2026-12-07T10:00:00Z',
    audience: 'anyone',
    shared_by_name: 'Руслан Амиров',
    link: { url: 'https://files/1?sig=first', expires_at: '2026-11-30T10:05:00Z' },
    ...over,
  };
}

function reply(status: number, body?: unknown, headers: Record<string, string> = {}) {
  const isJson = body !== undefined && typeof body !== 'string';
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: new Headers({ 'Content-Type': isJson ? 'application/json' : 'text/html', ...headers }),
    json: vi.fn(async () => {
      if (!isJson) throw new SyntaxError('Unexpected token <');
      return body;
    }),
  };
}

const linkCalls = () => fetchMock.mock.calls.filter((c) => /\/hr\/v1\/(shared-files|public\/files)\//.test(String(c[0])));
const isAnon = (c: unknown[]) => String(c[0]).includes('/hr/v1/public/files/');
const isJwt = (c: unknown[]) => String(c[0]).includes('/hr/v1/shared-files/');

function renderPage() {
  tokenSeq += 1;
  const token = `tok${tokenSeq}`;
  const view = render(
    <MemoryRouter initialEntries={[`/s/f/${token}`]}>
      <Routes>
        <Route path="/s/f/:token" element={<SharedFile />} />
        <Route path="/login" element={<p>Страница входа</p>} />
      </Routes>
    </MemoryRouter>,
  );
  return { ...view, token };
}

beforeEach(() => {
  fetchMock.mockReset();
  Object.values(mocks.client).forEach((fn) => fn.mockReset());
  mocks.refreshAccessToken.mockReset();
  mocks.getAccessToken.mockReset();
  mocks.getAccessToken.mockReturnValue(null);
  mocks.clearAuthStorage.mockReset();
  mocks.downloadFileUrl.mockReset();
  mocks.toast.mockReset();
  mocks.reportApiError.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
  // Общий клиент не вызван ни в одном сценарии (AC-24), сессия цела.
  expect(mocks.client.get).not.toHaveBeenCalled();
  expect(mocks.client.post).not.toHaveBeenCalled();
  expect(mocks.client.request).not.toHaveBeenCalled();
  expect(mocks.clearAuthStorage).not.toHaveBeenCalled();
});

describe('SharedFile — показ', () => {
  it('с токеном — один JWT-запрос, имя, «Поделился …», дата', async () => {
    mocks.getAccessToken.mockReturnValue('access-1');
    fetchMock.mockResolvedValueOnce(reply(200, okBody()));
    const { token } = renderPage();

    expect(await screen.findByText('Схема.png')).toBeInTheDocument();
    expect(screen.getByText(/Поделился Руслан Амиров/)).toBeInTheDocument();
    expect(screen.getByText(/07\.12\.2026/)).toBeInTheDocument();
    expect(linkCalls()).toHaveLength(1);
    expect(isJwt(linkCalls()[0])).toBe(true);
    expect(String(linkCalls()[0][0])).toContain(`/shared-files/${token}?mode=inline`);
    expect(mocks.refreshAccessToken).not.toHaveBeenCalled();
    expect(document.querySelector('.bg-page')).not.toBeNull();
  });

  it('без токена — только анонимный, название компании', async () => {
    fetchMock.mockResolvedValueOnce(reply(200, okBody({ shared_by_name: undefined, company_name: 'Hi-Tech Group' })));
    renderPage();
    expect(await screen.findByText(/Hi-Tech Group/)).toBeInTheDocument();
    expect(linkCalls()).toHaveLength(1);
    expect(isAnon(linkCalls()[0])).toBe(true);
  });

  it('старая сессия — файл показан, без /login', async () => {
    mocks.getAccessToken.mockReturnValue('stale');
    mocks.refreshAccessToken.mockRejectedValue(new Error('refresh expired'));
    fetchMock.mockResolvedValueOnce(reply(401, { detail: 'Not authenticated' }));
    fetchMock.mockResolvedValueOnce(reply(200, okBody({ shared_by_name: undefined, company_name: 'HTQ' })));
    renderPage();

    expect(await screen.findByText('Схема.png')).toBeInTheDocument();
    expect(screen.queryByText('Страница входа')).toBeNull();
    expect(linkCalls()).toHaveLength(2);
    expect(isAnon(linkCalls()[1])).toBe(true);
    expect(mocks.refreshAccessToken).toHaveBeenCalledTimes(1);
  });

  it('initialUrl — один запрос при монтировании, «Скачать» — второй тем же путём', async () => {
    mocks.getAccessToken.mockReturnValue('stale');
    mocks.refreshAccessToken.mockRejectedValue(new Error('refresh expired'));
    fetchMock.mockResolvedValueOnce(reply(401, {}));
    fetchMock.mockResolvedValueOnce(reply(200, okBody()));
    renderPage();
    const img = await screen.findByRole('img', { name: 'Схема.png' });
    expect(img).toHaveAttribute('src', 'https://files/1?sig=first');
    expect(linkCalls()).toHaveLength(2); // 401 → аноним: ветка старой сессии

    fetchMock.mockResolvedValueOnce(reply(200, okBody({ link: { url: 'https://files/1?dl=1', expires_at: 'x' } })));
    await userEvent.click(screen.getByRole('button', { name: 'Скачать файл' }));
    await waitFor(() => expect(mocks.downloadFileUrl).toHaveBeenCalledWith('https://files/1?dl=1'));
    const calls = linkCalls();
    expect(calls).toHaveLength(3);
    expect(isAnon(calls[2])).toBe(true);
    expect(String(calls[2][0])).toContain('mode=attachment');
    expect(mocks.refreshAccessToken).toHaveBeenCalledTimes(1);
  });

  it('initialUrl без лишней выдачи — путь со входом', async () => {
    mocks.getAccessToken.mockReturnValue('access-1');
    fetchMock.mockResolvedValueOnce(reply(200, okBody()));
    renderPage();
    await screen.findByRole('img', { name: 'Схема.png' });
    expect(linkCalls()).toHaveLength(1);
  });
});

describe('SharedFile — отказы', () => {
  const GONE = /Ссылка не работает: её отозвали, срок истёк или она только для сотрудников/;

  it('404 без входа — «Войти», со входом — без, «Компания не найдена» — тот же текст', async () => {
    fetchMock.mockResolvedValueOnce(reply(404, { detail: 'Link not found' }));
    const first = renderPage();
    expect(await screen.findByText(GONE)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Войти' })).toHaveAttribute('href', '/login');
    first.unmount();

    mocks.getAccessToken.mockReturnValue('access-1');
    fetchMock.mockResolvedValueOnce(reply(404, { detail: 'Link not found' }));
    const second = renderPage();
    expect(await screen.findByText(GONE)).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Войти' })).toBeNull();
    expect(linkCalls().filter(isAnon)).toHaveLength(1); // только первый рендер, JWT 404 анонимно не повторяется
    second.unmount();

    mocks.getAccessToken.mockReturnValue(null);
    fetchMock.mockResolvedValueOnce(reply(404, { detail: 'Компания не найдена' }));
    renderPage();
    expect(await screen.findByText(GONE)).toBeInTheDocument();
  });

  it('«Войти» возвращает на страницу ссылки', async () => {
    fetchMock.mockResolvedValueOnce(reply(404, { detail: 'Link not found' }));
    renderPage();
    await userEvent.click(await screen.findByRole('link', { name: 'Войти' }));
    expect(await screen.findByText('Страница входа')).toBeInTheDocument();
  });

  it('429: Retry-After 42 и text/html', async () => {
    fetchMock.mockResolvedValueOnce(reply(429, { detail: 'x', code: 'rate_limited' }, { 'Retry-After': '42' }));
    const first = renderPage();
    expect(await screen.findByText('Слишком много запросов. Повторите через 42 с.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Повторить' })).toBeInTheDocument();
    first.unmount();

    fetchMock.mockResolvedValueOnce(reply(429, '<html>429 Too Many Requests</html>'));
    renderPage();
    expect(await screen.findByText('Слишком много запросов. Повторите через минуту.')).toBeInTheDocument();
  });

  it('5xx — «Не удалось открыть ссылку» и «Повторить»', async () => {
    fetchMock.mockResolvedValueOnce(reply(502, '<html>bad gateway</html>'));
    fetchMock.mockResolvedValueOnce(reply(200, okBody()));
    renderPage();
    expect(await screen.findByText('Не удалось открыть ссылку')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Повторить' }));
    expect(await screen.findByRole('img', { name: 'Схема.png' })).toBeInTheDocument();
  });
});

describe('SharedFile — повторная выдача', () => {
  it('повторная выдача: 404 и 429 на «Скачать», 404 на повторе плеера', async () => {
    fetchMock.mockResolvedValueOnce(reply(200, okBody()));
    const first = renderPage();
    await screen.findByRole('img', { name: 'Схема.png' });

    fetchMock.mockResolvedValueOnce(reply(404, { detail: 'Link not found' }));
    await userEvent.click(screen.getByRole('button', { name: 'Скачать файл' }));
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledTimes(1));
    expect(JSON.stringify(mocks.toast.mock.calls[0][0])).toMatch(/Ссылка не работает/);

    fetchMock.mockResolvedValueOnce(reply(429, { detail: 'x' }, { 'Retry-After': '30' }));
    await userEvent.click(screen.getByRole('button', { name: 'Скачать файл' }));
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledTimes(2));
    expect(JSON.stringify(mocks.toast.mock.calls[1][0])).toContain('Повторите через 30 с.');

    fetchMock.mockResolvedValueOnce(reply(429, '<html>gateway</html>'));
    await userEvent.click(screen.getByRole('button', { name: 'Скачать файл' }));
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledTimes(3));
    expect(JSON.stringify(mocks.toast.mock.calls[2][0])).toContain('Повторите через минуту.');
    expect(mocks.downloadFileUrl).not.toHaveBeenCalled();
    expect(mocks.reportApiError).not.toHaveBeenCalled();
    first.unmount();

    // Видео: первый error просит ссылку заново, сервер отвечает 404.
    fetchMock.mockResolvedValueOnce(reply(200, okBody({ file: { name: 'clip.mp4', mime_type: 'video/mp4', extension: 'mp4', file_size: 10 } })));
    renderPage();
    const video = await waitFor(() => {
      const el = document.querySelector('video');
      expect(el).not.toBeNull();
      return el!;
    });
    fetchMock.mockResolvedValueOnce(reply(404, { detail: 'Link not found' }));
    await act(async () => {
      fireEvent.error(video);
    });
    expect(await screen.findByText(/Ссылка не работает/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Повторить' })).toBeNull();
  });

  it('запомненный путь на странице', async () => {
    mocks.getAccessToken.mockReturnValue('t1');
    fetchMock.mockResolvedValueOnce(reply(200, okBody()));
    renderPage();
    await screen.findByRole('img', { name: 'Схема.png' });

    mocks.getAccessToken.mockReturnValue('t2');
    fetchMock.mockResolvedValueOnce(reply(200, okBody({ link: { url: 'https://files/1?dl', expires_at: 'x' } })));
    await userEvent.click(screen.getByRole('button', { name: 'Скачать файл' }));
    await waitFor(() => expect(mocks.downloadFileUrl).toHaveBeenCalledWith('https://files/1?dl'));
    const last = linkCalls().at(-1)!;
    expect(isJwt(last)).toBe(true);
    expect(((last[1] as RequestInit).headers as Record<string, string>).Authorization).toBe('Bearer t2');
    expect(mocks.refreshAccessToken).not.toHaveBeenCalled();
  });
});

describe('SharedFile — маршрут', () => {
  it('маршрут /s/f/:token публичный, вид спокойный', () => {
    const route = publicRoutes.find((r) => r.path === '/s/f/:token');
    expect(route).toBeDefined();
    expect(route?.requiresAuth).toBeFalsy();
    expect(route?.requires).toBeUndefined();
    expect(protectedRoutes.some((r) => r.path.startsWith('/s/f'))).toBe(false);
    expect(uiStyleFor('/s/f/x')).toBe('calm');
  });
});
