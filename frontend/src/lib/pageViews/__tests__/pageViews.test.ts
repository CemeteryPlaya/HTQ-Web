/**
 * Отправка шаблона открытой страницы (волна 6, п.4; спека §2.4, AC-1…AC-7,
 * AC-9a, AC-10a, AC-12): шаблон по `matchRoutes`, отсев повтора за 5 с,
 * `fetch` с `keepalive` и JWT мимо общего клиента, «ждущий» шаблон до
 * появления токена.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';

import { companyFromHost } from '@/lib/auth/companySwitch';
import { getAccessToken } from '@/lib/auth/profileStorage';

import {
  flushPendingPageView,
  pageRouteFor,
  resetPageViewDedup,
  shouldSend,
  trackPageView,
} from '../pageViews';

vi.mock('@/lib/auth/companySwitch', () => ({ companyFromHost: vi.fn(() => 'group') }));
vi.mock('@/lib/auth/profileStorage', () => ({ getAccessToken: vi.fn(() => 'T') }));

const ENDPOINT = '/api/users/v1/page-views';

let fetchSpy: MockInstance<typeof fetch>;

const pageViewCalls = () => fetchSpy.mock.calls.filter(([u]) => u === ENDPOINT);
const bodies = () => pageViewCalls().map(([, init]) => (init as RequestInit).body);

beforeEach(() => {
  vi.resetAllMocks();
  resetPageViewDedup();
  fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 204 }));
  vi.mocked(getAccessToken).mockReturnValue('T');
  vi.mocked(companyFromHost).mockReturnValue('group');
  vi.useFakeTimers();
  vi.setSystemTime(0);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('pageRouteFor', () => {
  it.each([
    ['/tasks/123', '/tasks/:id'],
    ['/tasks/board', '/tasks/board'],
    ['/tasks/board/department/5/automation/rules', '/tasks/board/department/:id/automation/:section'],
    ['/hr/orders/7', '/hr/orders/:id'],
    ['/bpp/budgets/new', '/bpp/budgets/new'],
    ['/bpp/budgets/5', '/bpp/budgets/:id'],
    ['/bpp/requests/abc', '/bpp/requests/:id'],
    ['/tender/requests/9/edit', '/tender/requests/:id/edit'],
    ['/calendar/', '/calendar'],
    ['/tasks/automation/shared/SeCrEt123', '/tasks/automation/shared/:token'],
  ])('%s → %s', (pathname, route) => {
    expect(pageRouteFor(pathname)).toBe(route);
  });

  it.each([
    '/',
    '/login',
    '/supplier/abc',
    '/s/f/abc',
    '/join/abc',
    '/room/r1',
    '/tasks',
    '/bpp',
    '/bpp/unknown',
    '/tender',
    '/conference/history',
    '/companies/choose',
    '/no/such/page',
  ])('%s → null', (pathname) => {
    expect(pageRouteFor(pathname)).toBeNull();
  });
});

describe('shouldSend', () => {
  it('первый — да, 4999 — нет, 5000 — да', () => {
    expect(shouldSend('/a', 0)).toBe(true);
    expect(shouldSend('/a', 4999)).toBe(false);
    expect(shouldSend('/a', 5000)).toBe(true);
  });

  it('пропуск окно не продлевает', () => {
    expect(shouldSend('/a', 0)).toBe(true);
    expect(shouldSend('/a', 4000)).toBe(false);
    expect(shouldSend('/a', 5000)).toBe(true);
  });

  it('другой шаблон независим', () => {
    expect(shouldSend('/a', 0)).toBe(true);
    expect(shouldSend('/b', 100)).toBe(true);
  });

  it('A → B → A за 5 с — третье нет', () => {
    expect(shouldSend('/a', 0)).toBe(true);
    expect(shouldSend('/b', 100)).toBe(true);
    expect(shouldSend('/a', 200)).toBe(false);
  });
});

describe('trackPageView', () => {
  it('ровно один fetch с адресом, keepalive, заголовками и телом-шаблоном', () => {
    trackPageView('/tasks/42');
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(fetchSpy).toHaveBeenCalledWith(ENDPOINT, {
      method: 'POST',
      keepalive: true,
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer T' },
      body: '{"route":"/tasks/:id"}',
    });
  });

  it('секрет из пути не уходит', () => {
    trackPageView('/tasks/automation/shared/SeCrEt123');
    expect(JSON.stringify(fetchSpy.mock.calls)).not.toContain('SeCrEt123');
    expect(bodies()).toEqual(['{"route":"/tasks/automation/shared/:token"}']);
  });

  it('нет токена, голый домен, шаблона нет — fetch не зовётся', () => {
    vi.mocked(getAccessToken).mockReturnValue(null);
    trackPageView('/calendar');
    expect(fetchSpy).not.toHaveBeenCalled();

    vi.mocked(getAccessToken).mockReturnValue('T');
    vi.mocked(companyFromHost).mockReturnValue(null);
    trackPageView('/myprofile');
    expect(fetchSpy).not.toHaveBeenCalled();

    vi.mocked(companyFromHost).mockReturnValue('group');
    trackPageView('/supplier/abc');
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('отказ сети и ответы 401/500 — без исключений и без консоли', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const unhandled = vi.fn();
    process.on('unhandledRejection', unhandled);
    // Отказ сети — отклонённый промис в обёртке, которая не `instanceof
    // Promise`: шпион vitest (tinyspy) сам вешает обработчик на каждый
    // возвращённый Promise, и без обёртки потерянный `.catch` в коде не
    // дал бы необработанного отклонения — проверка ниже была бы пустой.
    const networkFailure = () => {
      const rejected = Promise.reject(new TypeError('Failed to fetch'));
      return {
        then: rejected.then.bind(rejected),
        catch: rejected.catch.bind(rejected),
        finally: rejected.finally.bind(rejected),
      } as unknown as Promise<Response>;
    };
    try {
      fetchSpy
        .mockImplementationOnce(networkFailure)
        .mockResolvedValueOnce(new Response(null, { status: 401 }))
        .mockResolvedValueOnce(new Response(null, { status: 500 }));
      expect(() => trackPageView('/calendar')).not.toThrow();
      expect(() => trackPageView('/myprofile')).not.toThrow();
      expect(() => trackPageView('/tasks/1')).not.toThrow();
      await vi.runAllTimersAsync();
      // Node сообщает о необработанном отклонении после очереди микрозадач —
      // дать ему настоящий оборот цикла событий.
      vi.useRealTimers();
      await new Promise((resolve) => setTimeout(resolve, 10));
      expect(pageViewCalls()).toHaveLength(3);
      expect(error).not.toHaveBeenCalled();
      expect(warn).not.toHaveBeenCalled();
      expect(log).not.toHaveBeenCalled();
      expect(unhandled).not.toHaveBeenCalled();
    } finally {
      process.off('unhandledRejection', unhandled);
    }
  });

  it('отметка отсева — только при отправке', () => {
    vi.mocked(getAccessToken).mockReturnValue(null);
    trackPageView('/calendar', 0);
    vi.mocked(getAccessToken).mockReturnValue('T');
    trackPageView('/calendar', 0);
    expect(bodies()).toEqual(['{"route":"/calendar"}']);
  });
});

describe('ждущий шаблон', () => {
  it('без токена — нет; токен появился — flush отправляет один раз', () => {
    vi.mocked(getAccessToken).mockReturnValue(null);
    trackPageView('/myprofile');
    expect(fetchSpy).not.toHaveBeenCalled();
    vi.mocked(getAccessToken).mockReturnValue('T');
    flushPendingPageView();
    expect(bodies()).toEqual(['{"route":"/myprofile"}']);
    flushPendingPageView();
    expect(bodies()).toEqual(['{"route":"/myprofile"}']);
  });

  it('переход без токена заменяет ждущий', () => {
    vi.mocked(getAccessToken).mockReturnValue(null);
    trackPageView('/myprofile');
    trackPageView('/calendar');
    vi.mocked(getAccessToken).mockReturnValue('T');
    flushPendingPageView();
    expect(bodies()).toEqual(['{"route":"/calendar"}']);
  });

  it('переход без шаблона сбрасывает ждущий', () => {
    vi.mocked(getAccessToken).mockReturnValue(null);
    trackPageView('/myprofile');
    trackPageView('/supplier/x');
    vi.mocked(getAccessToken).mockReturnValue('T');
    flushPendingPageView();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('настоящая отправка из trackPageView сбрасывает ждущий', () => {
    vi.mocked(getAccessToken).mockReturnValue(null);
    trackPageView('/myprofile');
    vi.mocked(getAccessToken).mockReturnValue('T');
    trackPageView('/calendar');
    flushPendingPageView();
    expect(bodies()).toEqual(['{"route":"/calendar"}']);
  });

  it('отсев 5 с действует и для ждущего', () => {
    trackPageView('/myprofile', 0);
    vi.mocked(getAccessToken).mockReturnValue(null);
    trackPageView('/myprofile', 1000);
    vi.mocked(getAccessToken).mockReturnValue('T');
    flushPendingPageView(1000);
    expect(bodies()).toEqual(['{"route":"/myprofile"}']);
  });
});

describe('литерал адреса', () => {
  const HERE = path.dirname(fileURLToPath(import.meta.url));
  const SRC = path.resolve(HERE, '../../..');

  function sourceFiles(dir: string): string[] {
    const out: string[] = [];
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === '__tests__') continue;
        out.push(...sourceFiles(full));
      } else if (/\.(ts|tsx)$/.test(entry.name) && !/\.test\./.test(entry.name)) {
        out.push(full);
      }
    }
    return out;
  }

  it('адрес ручки — только в pageViews.ts', () => {
    const holders = sourceFiles(SRC)
      .filter((file) => fs.readFileSync(file, 'utf-8').includes(`'${ENDPOINT}'`))
      .map((file) => path.relative(SRC, file).split(path.sep).join('/'));
    expect(holders).toEqual(['lib/pageViews/pageViews.ts']);
  });

  it('pageViews.ts не импортирует общий клиент', () => {
    const source = fs.readFileSync(path.resolve(SRC, 'lib/pageViews/pageViews.ts'), 'utf-8');
    expect(source).not.toContain('@/api/client');
  });
});
