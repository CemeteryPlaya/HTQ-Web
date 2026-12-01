/**
 * Контракт `fetchProjectDailyReports` с ручкой выработки проекта (волна 4,
 * п.13; R4.2 — `GET tasks/v1/projects/<id>/daily-reports/` с `date_from`,
 * `date_to`): страница «Выработка» мокает `@/api/tasks` целиком, поэтому адрес
 * и параметры проверяются здесь, на моке клиента.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), put: vi.fn(), patch: vi.fn(), delete: vi.fn() }));
vi.mock('@/api/client', () => ({ default: api }));

import { fetchProjectDailyReports } from '@/api/tasks';

const ROW = {
  id: 1, task_id: 11, task_key: 'T-11', task_summary: 'Кладка стен', task_visible: false,
  volume_type_id: 4, volume_type_name: 'Кладка', unit: 'sq_meter', author_id: 5,
  author_name: 'Иван Петров', work_date: '2026-12-01', quantity: 12, headcount: 4, comment: null,
  current_revision: 1, created_at: '2026-12-01T09:00:00Z', updated_at: '2026-12-01T09:00:00Z',
  site_id: null, site_name: null, site_block_id: null, site_block_name: null,
};

beforeEach(() => {
  for (const fn of Object.values(api)) fn.mockReset();
});

describe('fetchProjectDailyReports', () => {
  it('fetchProjectDailyReports — GET tasks/v1/projects/7/daily-reports/ с params date_from, date_to; ответ — массив строк', async () => {
    api.get.mockResolvedValueOnce({ data: [ROW] });
    const rows = await fetchProjectDailyReports(7, '2026-09-01', '2026-12-02');
    expect(api.get).toHaveBeenCalledWith(
      expect.stringMatching(/tasks\/v1\/projects\/7\/daily-reports\/$/),
      { params: { date_from: '2026-09-01', date_to: '2026-12-02' } },
    );
    expect(rows).toEqual([ROW]);
  });
});
