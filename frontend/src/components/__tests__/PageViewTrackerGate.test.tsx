/**
 * Трекер страниц в воротах оболочки — наблюдатель профиля, а не запрос
 * (волна 6, п.4; спека §2.4, AC-11a). Здесь `AppShellGate`,
 * `useActiveProfile` и `profileStorage` настоящие, замокан только общий
 * клиент. Таймеры настоящие: TanStack Query уведомляет подписчиков через
 * `setTimeout(cb, 0)`, на fake-таймерах перерисовка после `setQueryData`
 * не пришла бы.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { act, render, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';

import api from '@/api/client';
import { AppShellGate } from '@/app/components/AppShellGate';
import { PageViewTracker } from '@/components/PageViewTracker';
import { resetPageViewDedup } from '@/lib/pageViews/pageViews';

vi.mock('@/api/client', () => ({ default: { get: vi.fn(() => new Promise(() => {})) } }));

const ENDPOINT = '/api/users/v1/page-views';

let fetchSpy: MockInstance<typeof fetch>;

const pageViewCalls = () => fetchSpy.mock.calls.filter(([u]) => u === ENDPOINT);
const bodies = () => pageViewCalls().map(([, init]) => (init as RequestInit).body);

function tree(qc: QueryClient, pathname: string) {
  return (
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={[pathname]}>
        <AppShellGate>
          <PageViewTracker />
        </AppShellGate>
      </MemoryRouter>
    </QueryClientProvider>
  );
}

const newClient = () => new QueryClient({ defaultOptions: { queries: { retry: false } } });

beforeEach(() => {
  vi.resetAllMocks();
  resetPageViewDedup();
  fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 204 }));
  vi.mocked(api.get).mockImplementation(() => new Promise(() => {}));
  vi.stubGlobal('location', {
    host: 'group.localhost:3000',
    hostname: 'group.localhost',
    pathname: '/',
    search: '',
    hash: '',
    protocol: 'http:',
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  // Напрямую, а не clearAuthStorage(): та отложенно шлёт client-events (план, У-5).
  localStorage.clear();
  document.cookie = 'access=; Expires=Thu, 01 Jan 1970 00:00:00 GMT; Path=/';
});

describe('PageViewTracker в воротах оболочки', () => {
  it('(а) с токеном — одна отправка, profile/me не запрошен', async () => {
    localStorage.setItem('access', 'T');
    const qc = newClient();
    const { rerender } = render(tree(qc, '/tasks/1'));
    await waitFor(() => expect(pageViewCalls()).toHaveLength(1));
    expect(bodies()).toEqual(['{"route":"/tasks/:id"}']);
    expect(api.get).not.toHaveBeenCalledWith('users/v1/profile/me', expect.anything());
    expect(api.get).not.toHaveBeenCalled();

    rerender(tree(qc, '/tasks/1'));
    await new Promise((r) => setTimeout(r, 20));
    expect(pageViewCalls()).toHaveLength(1);
    expect(api.get).not.toHaveBeenCalled();
  });

  it('(б) без токена — ждущий уходит, когда профиль и токен появились', async () => {
    const qc = newClient();
    render(tree(qc, '/tasks/1'));
    await new Promise((r) => setTimeout(r, 20));
    expect(pageViewCalls()).toHaveLength(0);

    act(() => {
      localStorage.setItem('access', 'T');
      qc.setQueryData(['profile'], { id: 1, username: 'u' });
    });
    await waitFor(() => expect(pageViewCalls()).toHaveLength(1));
    expect(bodies()).toEqual(['{"route":"/tasks/:id"}']);
    expect(api.get).not.toHaveBeenCalled();
  });

  it('(в) /s/f/x — ни отправки, ни запроса профиля (защита на будущее; место в воротах доказывают AC-11 и inGate)', async () => {
    localStorage.setItem('access', 'T');
    render(tree(newClient(), '/s/f/x'));
    await new Promise((r) => setTimeout(r, 20));
    expect(pageViewCalls()).toHaveLength(0);
    expect(api.get).not.toHaveBeenCalled();
  });

  it('трекер — наблюдатель: useActiveProfile({ enabled: false })', () => {
    const HERE = path.dirname(fileURLToPath(import.meta.url));
    const source = fs.readFileSync(path.resolve(HERE, '../PageViewTracker.tsx'), 'utf-8');
    expect(source).toContain('useActiveProfile({ enabled: false })');
  });
});
