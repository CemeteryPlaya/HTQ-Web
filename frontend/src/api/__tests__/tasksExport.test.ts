/**
 * Выгрузка таблицы задач в MS Project (волна 4, п.9; спека §2.4 п.1, AC-3а,
 * AC-3б, AC-4, AC-5): `downloadTasksMspdi` — файл запросом с JWT и три ветки
 * разбора ошибки, у которой тело — `Blob`.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), put: vi.fn(), patch: vi.fn(), delete: vi.fn() }));
vi.mock('@/api/client', () => ({ default: api }));
const saveBlob = vi.hoisted(() => vi.fn());
vi.mock('@/lib/download', () => ({ saveBlob }));
const toastError = vi.hoisted(() => vi.fn());
vi.mock('sonner', () => ({ toast: { error: toastError, success: vi.fn(), info: vi.fn() } }));

import { downloadTasksMspdi } from '@/api/tasks';
import { reportApiError } from '@/lib/apiError';

const TOO_MANY = 'В отборе больше 5000 задач — сузьте отбор';

/** Форма отказа: объект axios с `response` или свёрнутая 5xx. */
type Failure = Error & {
  status?: number;
  isServerError?: boolean;
  response: { status: number; data: { detail?: string } };
};

/** Ошибка, которую отдаёт `downloadTasksMspdi` (она бросает всегда). */
async function failure(): Promise<Failure> {
  try {
    await downloadTasksMspdi({ status: 'todo' }, 'tasks-2026-12-01.xml');
  } catch (err) {
    return err as Failure;
  }
  throw new Error('downloadTasksMspdi не отклонилась');
}

beforeEach(() => {
  for (const fn of Object.values(api)) fn.mockReset();
  saveBlob.mockReset();
  toastError.mockReset();
});

describe('downloadTasksMspdi', () => {
  it('адрес с переименованными параметрами, responseType blob, saveBlob с именем', async () => {
    const blob = new Blob(['<Project/>'], { type: 'application/xml' });
    api.get.mockResolvedValueOnce({ data: blob });
    await downloadTasksMspdi(
      { department: '5', status: 'todo', search: 'акт' }, 'tasks-2026-12-01.xml',
    );
    expect(api.get).toHaveBeenCalledTimes(1);
    const [url, config] = api.get.mock.calls[0];
    expect(url).toMatch(/tasks\/v1\/tasks\/export\.mspdi\.xml\?/);
    const query = new URLSearchParams(url.split('?')[1]);
    expect(query.get('department_id')).toBe('5');
    expect(query.has('department')).toBe(false);
    expect(query.get('status')).toBe('todo');
    expect(query.get('search')).toBe('акт');
    expect(config).toEqual({ responseType: 'blob' });
    expect(saveBlob).toHaveBeenCalledWith(blob, 'tasks-2026-12-01.xml');
  });

  it('422 и 403 из JSON-Blob → разобранный response.data.detail и тост', async () => {
    api.get.mockRejectedValueOnce({
      response: {
        status: 422,
        data: new Blob([JSON.stringify({ detail: TOO_MANY })], { type: 'application/json' }),
      },
    });
    const err422 = await failure();
    expect(err422.response.status).toBe(422);
    expect(err422.response.data).not.toBeInstanceOf(Blob);
    expect(err422.response.data.detail).toBe(TOO_MANY);
    reportApiError(err422, 'Не удалось выгрузить задачи');
    expect(toastError).toHaveBeenLastCalledWith(TOO_MANY, undefined);

    api.get.mockRejectedValueOnce({
      response: {
        status: 403,
        data: new Blob([JSON.stringify({ detail: 'Недостаточно прав' })], { type: 'application/json' }),
      },
    });
    const err403 = await failure();
    expect(err403.response.status).toBe(403);
    expect(err403.response.data.detail).toBe('Недостаточно прав');
    reportApiError(err403, 'Не удалось выгрузить задачи');
    expect(toastError).toHaveBeenLastCalledWith('Недостаточно прав', undefined);
    expect(saveBlob).not.toHaveBeenCalled();
  });

  it('503 без response → текст выгрузки; 500 и сеть — тот же объект', async () => {
    api.get.mockRejectedValueOnce(Object.assign(
      new Error('Внутренняя ошибка сервера (503). Попробуйте позже.'),
      { status: 503, isServerError: true },
    ));
    const err503 = await failure();
    expect(err503).toBeInstanceOf(Error);
    expect(err503.status).toBe(503);
    expect(err503.isServerError).toBe(true);
    expect(err503.message).toMatch(/^Выгрузка сейчас недоступна \(503\)/);
    reportApiError(err503, 'Не удалось выгрузить задачи');
    expect(toastError).toHaveBeenLastCalledWith(err503.message, undefined);

    const err500 = Object.assign(
      new Error('Внутренняя ошибка сервера (500). Попробуйте позже.'),
      { status: 500, isServerError: true },
    );
    api.get.mockRejectedValueOnce(err500);
    expect(await failure()).toBe(err500);

    const network = new Error('Network Error');
    api.get.mockRejectedValueOnce(network);
    expect(await failure()).toBe(network);
    expect(saveBlob).not.toHaveBeenCalled();
  });

  it('HTML-Blob и пустое тело → тот же объект, разбор не бросает', async () => {
    const html = { response: { status: 502, data: new Blob(['<html>502</html>'], { type: 'text/html' }) } };
    api.get.mockRejectedValueOnce(html);
    expect(await failure()).toBe(html);

    const empty = { response: { status: 404, data: '' } };
    api.get.mockRejectedValueOnce(empty);
    expect(await failure()).toBe(empty);
    expect(saveBlob).not.toHaveBeenCalled();
  });
});
