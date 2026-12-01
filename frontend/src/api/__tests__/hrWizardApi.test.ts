/**
 * Обёртки ручек мастера создания сотрудника (волна 3, спека §2.5 п.5, §2.6 п.1):
 * черновик `employees/draft` и поиск приказов о приёме `orders/hire-candidates`.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), put: vi.fn(), patch: vi.fn(), delete: vi.fn() }));
vi.mock('@/api/client', () => ({ default: api }));

import {
  createEmployeeWithCard, deleteEmployeeDraft, fetchEmployeeDraft, fetchHireCandidates, saveEmployeeDraft,
} from '@/api/hr';

const DRAFT = {
  step: 3,
  data: { form: { last_name: 'Иванов' } },
  updated_at: '2026-12-01T09:00:00+05:00',
};

beforeEach(() => {
  for (const fn of Object.values(api)) fn.mockReset();
});

describe('api/hr — мастер создания', () => {
  it('черновик — GET/PUT/DELETE employees/draft', async () => {
    api.get.mockResolvedValueOnce({ data: { draft: null } });
    expect(await fetchEmployeeDraft()).toEqual({ draft: null });
    expect(api.get).toHaveBeenCalledWith(expect.stringMatching(/hr\/v1\/employees\/draft$/));

    api.get.mockResolvedValueOnce({ data: { draft: DRAFT } });
    expect(await fetchEmployeeDraft()).toEqual({ draft: DRAFT });

    const body = { step: 3, data: DRAFT.data as never };
    api.put.mockResolvedValueOnce({ data: { draft: DRAFT } });
    expect(await saveEmployeeDraft(body)).toEqual({ draft: DRAFT });
    expect(api.put).toHaveBeenCalledWith(expect.stringMatching(/hr\/v1\/employees\/draft$/), body);

    api.delete.mockResolvedValueOnce({ status: 204, data: '' });
    await expect(deleteEmployeeDraft()).resolves.toBeUndefined();
    expect(api.delete).toHaveBeenCalledWith(expect.stringMatching(/hr\/v1\/employees\/draft$/));
  });

  it('fetchHireCandidates — GET orders/hire-candidates с ФИО в params, ответ — items', async () => {
    const item = { id: 5, candidate_name: 'Иванов Иван' };
    api.get.mockResolvedValueOnce({ data: { items: [item] } });
    const names = { last_name: 'Иванов', first_name: 'Иван', middle_name: '' };
    expect(await fetchHireCandidates(names)).toEqual([item]);
    expect(api.get).toHaveBeenCalledWith(
      expect.stringMatching(/hr\/v1\/orders\/hire-candidates$/), { params: names },
    );

    api.get.mockResolvedValueOnce({ data: {} });
    expect(await fetchHireCandidates(names)).toEqual([]);
  });

  it('createEmployeeWithCard отдаёт hire_order ответа', async () => {
    const hire = { id: 12, state: 'pending', linked: false, history_written: false, registration: null };
    api.post.mockResolvedValueOnce({ data: { id: 99, first_name: 'Иван', last_name: 'Иванов', hire_order: hire } });
    const created = await createEmployeeWithCard({ first_name: 'Иван' });
    expect(created.id).toBe(99);
    expect(created.hire_order).toEqual(hire);
  });
});
