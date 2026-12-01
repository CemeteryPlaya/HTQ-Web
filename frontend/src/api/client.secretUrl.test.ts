/**
 * Консоль общего клиента не печатает токен ссылки на шаблон автоматизации
 * (волна 4, п.12; спека §2.6 п.7, AC-17а): перехватчик пишет адрес запроса в
 * `console.error` на 5xx и в `console.warn` на 403 после обновления токена —
 * адрес проходит `maskSecretUrl`; соседние пути не меняются.
 */
import axios, { AxiosError, type AxiosAdapter, type InternalAxiosRequestConfig } from 'axios';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn(), info: vi.fn() } }));

import api from './client';
import { REFRESH_TOKEN_KEY } from '@/lib/auth/profileStorage';

const SECRET = 'Tok_123secret';

/** Транспорт, который на любой запрос отвечает `status`. */
function respond(status: number): AxiosAdapter {
  return (async (config: InternalAxiosRequestConfig) => {
    throw new AxiosError('fail', status >= 500 ? 'ERR_BAD_RESPONSE' : 'ERR_BAD_REQUEST', config, null, {
      status, statusText: String(status), headers: {}, config, data: { detail: 'нет' },
    });
  }) as AxiosAdapter;
}

/** Все аргументы всех вызовов шпиона одной строкой. */
const printed = (spy: { mock: { calls: unknown[][] } }) =>
  spy.mock.calls.map((call) => call.map((arg) => String(arg)).join(' ')).join('\n');

const original = api.defaults.adapter;
let error: ReturnType<typeof vi.spyOn>;
let warn: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});

afterEach(() => {
  api.defaults.adapter = original;
  error.mockRestore();
  warn.mockRestore();
  window.localStorage.removeItem(REFRESH_TOKEN_KEY);
  vi.restoreAllMocks();
});

describe('api/client — адрес с секретом в консоли', () => {
  it('500 на shared/<токен> — в console.error нет токена, есть shared/***', async () => {
    api.defaults.adapter = respond(500);
    await expect(api.get(`tasks/v1/automation-templates/shared/${SECRET}`)).rejects.toBeTruthy();
    const text = printed(error);
    expect(text).toContain('[api] Ошибка 500');
    expect(text).toContain('automation-templates/shared/***');
    expect(text).not.toContain(SECRET);
  });

  it('403 после обновления на shared/<токен>/copy — console.warn без токена, с shared/***/copy', async () => {
    window.localStorage.setItem(REFRESH_TOKEN_KEY, 'refresh-token');
    vi.spyOn(axios, 'post').mockResolvedValue({ data: { access: 'fresh-access' } } as never);
    api.defaults.adapter = respond(403);
    await expect(api.post(`tasks/v1/automation-templates/shared/${SECRET}/copy`)).rejects.toBeTruthy();
    const text = printed(warn);
    expect(text).toContain('403 после обновления токена');
    expect(text).toContain('shared/***/copy');
    expect(text).not.toContain(SECRET);
    expect(printed(error)).not.toContain(SECRET);
  });

  it('500 на boards/automation/7 — адрес без изменений', async () => {
    api.defaults.adapter = respond(500);
    await expect(api.get('tasks/v1/boards/automation/7')).rejects.toBeTruthy();
    expect(printed(error)).toContain('tasks/v1/boards/automation/7');
  });
});
