/**
 * Глобальный поиск (H-07): один сломанный источник не гасит остальные.
 *
 * Поломка, которую ловим: вызов несуществующего метода бросал TypeError
 * СИНХРОННО, ещё при сборке аргументов `Promise.all`, — до всякого `.catch`.
 * Поэтому проверяем и синхронный бросок, и отказ промиса, и в обоих режимах
 * подмены: строгий режим среды разработчика тоже не должен гасить выдачу.
 */
import i18next from 'i18next';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const fetchTasks = vi.fn();
const fetchEmployees = vi.fn();
const searchFiles = vi.fn();
const listNews = vi.fn();

vi.mock('@/api/tasks', () => ({ fetchTasks: (...a: unknown[]) => fetchTasks(...a) }));
vi.mock('@/api/hr', () => ({ fetchEmployees: (...a: unknown[]) => fetchEmployees(...a) }));
vi.mock('@/api/fileManager', () => ({ searchFiles: (...a: unknown[]) => searchFiles(...a) }));
vi.mock('@/api/cms', () => ({ cmsApi: { listNews: (...a: unknown[]) => listNews(...a) } }));
vi.mock('@/lib/telemetry', () => ({ logUserAction: vi.fn() }));
vi.mock('@/i18n', () => ({ default: i18next }));

import { globalSearch, globalSearchWithStatus } from '../search';

const TASK = { id: 18, key: 'TASK-18', summary: 'Смонтировать щит' };
const NEWS = { id: 3, slug: 'montazh', title: 'Монтаж завершён', category: { id: 1, slug: 'c', name: 'Объекты' } };

beforeEach(() => {
  fetchTasks.mockResolvedValue([TASK]);
  fetchEmployees.mockResolvedValue([]);
  searchFiles.mockResolvedValue([]);
  listNews.mockResolvedValue({ data: { items: [NEWS], page: 1, page_size: 5, total: 1, has_next: false } });
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'debug').mockImplementation(() => {});
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('globalSearch', () => {
  it('находит задачу и новость; новости — через listNews с q и page_size', async () => {
    const result = await globalSearchWithStatus('Смонтировать');

    expect(result.failed).toEqual([]);
    expect(result.items.map((i) => i.id)).toEqual(['task-18', 'news-3']);
    expect(result.items[1]).toMatchObject({ subtitle: 'Объекты', href: '/news/montazh' });
    expect(listNews).toHaveBeenCalledWith({ q: 'Смонтировать', page_size: 5 });
  });

  it('короткий запрос никуда не ходит', async () => {
    expect(await globalSearchWithStatus(' a ')).toEqual({ items: [], failed: [] });
    expect(fetchTasks).not.toHaveBeenCalled();
  });

  it.each(['log', 'strict'])('синхронный бросок источника не гасит остальные (режим %s)', async (mode) => {
    vi.stubEnv('VITE_FALLBACK_MODE', mode);
    listNews.mockImplementation(() => {
      throw new TypeError('cmsApi.getNews is not a function');
    });

    const result = await globalSearchWithStatus('Смонтировать');

    expect(result.items.map((i) => i.id)).toEqual(['task-18']);
    expect(result.failed).toEqual(['news']);
  });

  it.each(['log', 'strict'])('отказ сервера у источника помечает только его (режим %s)', async (mode) => {
    vi.stubEnv('VITE_FALLBACK_MODE', mode);
    fetchTasks.mockRejectedValue(Object.assign(new Error('boom'), { status: 500, isServerError: true }));

    const result = await globalSearchWithStatus('Монтаж');

    expect(result.items.map((i) => i.id)).toEqual(['news-3']);
    expect(result.failed).toEqual(['task']);
  });

  it('«нет доступа» (403) — категория просто пуста, без пометки о сбое', async () => {
    vi.stubEnv('VITE_FALLBACK_MODE', 'strict');
    fetchEmployees.mockRejectedValue({ response: { status: 403 } });

    const result = await globalSearchWithStatus('Монтаж');

    expect(result.failed).toEqual([]);
    expect(result.items.map((i) => i.id)).toEqual(['task-18', 'news-3']);
  });

  it('globalSearch отдаёт только найденное', async () => {
    expect((await globalSearch('Монтаж')).map((i) => i.id)).toEqual(['task-18', 'news-3']);
  });
});
