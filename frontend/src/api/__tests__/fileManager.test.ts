/**
 * API «Файлов отдела»: метод, путь и тело каждой обёртки (спека волны 2,
 * §2.5 AC-1; функции доступов — §2.6 п.1, контракт ручек §2.3).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({
  get: vi.fn(),
  post: vi.fn(),
  patch: vi.fn(),
  delete: vi.fn(),
}));
vi.mock('@/api/client', () => ({ default: api }));

import {
  createFileShareLink,
  fetchDepartmentFile,
  fetchDepartmentFileLink,
  fetchSharedWithMe,
  listFileShares,
  revokeFileShare,
  searchShareRecipients,
  shareFileWithUsers,
  updateDepartmentFile,
} from '@/api/fileManager';

beforeEach(() => {
  for (const fn of Object.values(api)) {
    fn.mockReset();
    fn.mockResolvedValue({ data: {} });
  }
});

describe('fileManager — ссылка, карточка, описание', () => {
  it('fetchDepartmentFileLink(5, "attachment") — GET …/department-files/5/link с mode', async () => {
    api.get.mockResolvedValue({ data: { url: 'https://x/y?sig=1', expires_at: '2026-11-30T10:05:00Z' } });
    const link = await fetchDepartmentFileLink(5, 'attachment');
    expect(api.get).toHaveBeenCalledTimes(1);
    const [path, config] = api.get.mock.calls[0];
    expect(path).toMatch(/hr\/v1\/department-files\/5\/link$/);
    expect(config).toEqual({ params: { mode: 'attachment' } });
    expect(link).toEqual({ url: 'https://x/y?sig=1', expires_at: '2026-11-30T10:05:00Z' });

    await fetchDepartmentFileLink(5);
    expect(api.get.mock.calls[1][1]).toEqual({ params: { mode: 'inline' } });
  });

  it('fetchDepartmentFile и updateDepartmentFile — метод, путь, тело', async () => {
    api.get.mockResolvedValue({ data: { id: 7, name: 'a.pdf' } });
    api.patch.mockResolvedValue({ data: { id: 7, description: 'новое' } });

    expect(await fetchDepartmentFile(7)).toEqual({ id: 7, name: 'a.pdf' });
    expect(api.get.mock.calls[0][0]).toMatch(/hr\/v1\/department-files\/7$/);

    expect(await updateDepartmentFile(7, { description: 'новое' })).toEqual({ id: 7, description: 'новое' });
    const [path, body] = api.patch.mock.calls[0];
    expect(path).toMatch(/hr\/v1\/department-files\/7$/);
    expect(body).toEqual({ description: 'новое' });
  });
});

describe('fileManager — доступы и ссылки (контракт §2.3)', () => {
  it.each([
    {
      name: 'listFileShares',
      call: () => listFileShares(12),
      method: 'get' as const,
      path: /hr\/v1\/department-files\/12\/shares$/,
      arg: undefined,
    },
    {
      name: 'shareFileWithUsers',
      call: () => shareFileWithUsers(12, { user_ids: [3, 4], expires_in_days: 30 }),
      method: 'post' as const,
      path: /hr\/v1\/department-files\/12\/shares$/,
      arg: { kind: 'user', user_ids: [3, 4], expires_in_days: 30 },
    },
    {
      name: 'createFileShareLink',
      call: () => createFileShareLink(12, { audience: 'anyone', expires_in_days: 7, confirm_external: true }),
      method: 'post' as const,
      path: /hr\/v1\/department-files\/12\/shares$/,
      arg: { kind: 'link', audience: 'anyone', expires_in_days: 7, confirm_external: true },
    },
    {
      name: 'revokeFileShare',
      call: () => revokeFileShare(55),
      method: 'delete' as const,
      path: /hr\/v1\/department-file-shares\/55$/,
      arg: undefined,
    },
    {
      name: 'fetchSharedWithMe',
      call: () => fetchSharedWithMe(),
      method: 'get' as const,
      path: /hr\/v1\/department-files\/shared-with-me$/,
      arg: undefined,
    },
    {
      name: 'searchShareRecipients',
      call: () => searchShareRecipients('ив'),
      method: 'get' as const,
      path: /hr\/v1\/department-files\/share-recipients$/,
      arg: { params: { q: 'ив' } },
    },
  ])('$name — метод, путь, тело', async ({ call, method, path, arg }) => {
    await call();
    expect(api[method]).toHaveBeenCalledTimes(1);
    const [calledPath, second] = api[method].mock.calls[0];
    expect(calledPath).toMatch(path);
    expect(second).toEqual(arg);
    for (const other of (['get', 'post', 'patch', 'delete'] as const).filter((m) => m !== method)) {
      expect(api[other]).not.toHaveBeenCalled();
    }
  });

  it('списки разворачиваются из массива и из results', async () => {
    api.get.mockResolvedValueOnce({ data: [{ id: 1 }] });
    expect(await listFileShares(1)).toEqual([{ id: 1 }]);
    api.get.mockResolvedValueOnce({ data: { results: [{ share_id: 2 }] } });
    expect(await fetchSharedWithMe()).toEqual([{ share_id: 2 }]);
    api.get.mockResolvedValueOnce({ data: [{ user_id: 3, name: 'Иван', email: 'i@x.kz' }] });
    expect(await searchShareRecipients('ив')).toEqual([{ user_id: 3, name: 'Иван', email: 'i@x.kz' }]);
  });
});
