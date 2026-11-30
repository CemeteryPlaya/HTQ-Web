/**
 * Вкладка «Мне поделились» (спека волны 2, §2.6 п.5, AC-8, AC-11, AC-12).
 */
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useLocation } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import SharedWithMe from '@/pages/departmentFiles/SharedWithMe';
import { renderWithProviders } from '@/test/renderWithProviders';
import type { SharedWithMeItem } from '@/types/fileManager';

const api = vi.hoisted(() => ({
  fetchSharedWithMe: vi.fn(),
  fetchDepartmentFileLink: vi.fn(),
  fetchDepartmentFile: vi.fn(),
  updateDepartmentFile: vi.fn(),
  downloadFileUrl: vi.fn(),
}));
vi.mock('@/api/fileManager', () => api);

const toast = vi.hoisted(() => vi.fn());
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast, dismiss: vi.fn(), toasts: [] }) }));

function item(id: number, name: string): SharedWithMeItem {
  return {
    share_id: 900 + id,
    file: {
      id,
      folder: 7,
      file_folder: null,
      name,
      file: `uuid-${id}`,
      file_url: `/api/media/v1/files/uuid-${id}`,
      file_size: 2048,
      mime_type: 'image/png',
      uploaded_by: 3,
      uploaded_by_name: 'Руслан Амиров',
      description: '',
      created_at: '2026-11-01T10:00:00Z',
      updated_at: '2026-11-01T10:00:00Z',
      extension: 'png',
    },
    department_name: 'Снабжение',
    shared_by_name: 'Руслан Амиров',
    expires_at: '2026-12-07T10:00:00Z',
  };
}

function Location() {
  const location = useLocation();
  return <output data-testid="location">{location.pathname + location.search}</output>;
}

function renderTab(route = '/files?tab=shared') {
  return renderWithProviders(
    <>
      <SharedWithMe />
      <Location />
    </>,
    { route },
  );
}

beforeEach(() => {
  Object.values(api).forEach((fn) => fn.mockReset());
  toast.mockReset();
  api.fetchDepartmentFileLink.mockResolvedValue({ url: 'https://files/12?sig=1', expires_at: 'x' });
});

describe('SharedWithMe', () => {
  it('карточки: имя, размер, от кого, отдел, срок; без «Поделиться»', async () => {
    api.fetchSharedWithMe.mockResolvedValue([item(12, 'Схема.png'), item(13, 'План.png')]);
    renderTab();
    expect(await screen.findByText('Схема.png')).toBeInTheDocument();
    expect(screen.getAllByText(/от Руслан Амиров/)).toHaveLength(2);
    expect(screen.getAllByText('Снабжение')).toHaveLength(2);
    expect(screen.getAllByText(/до 07\.12\.2026/)).toHaveLength(2);
    expect(screen.getAllByRole('button', { name: 'Просмотр' })).toHaveLength(2);
    expect(screen.getAllByRole('button', { name: 'Скачать' })).toHaveLength(2);
    expect(screen.getAllByRole('button', { name: 'Свойства' })).toHaveLength(2);
    expect(screen.queryByRole('button', { name: 'Поделиться' })).toBeNull();
  });

  it('?file=12 в списке — один предпросмотр', async () => {
    api.fetchSharedWithMe.mockResolvedValue([item(12, 'Схема.png')]);
    renderTab('/files?tab=shared&file=12');
    const dialog = await screen.findByRole('dialog');
    expect(await screen.findByRole('img', { name: 'Схема.png' })).toBeInTheDocument();
    expect(dialog).toBeInTheDocument();
    expect(api.fetchDepartmentFileLink).toHaveBeenCalledTimes(1);
    expect(api.fetchDepartmentFileLink).toHaveBeenCalledWith(12, 'inline');
  });

  it('?file= нет в списке — тост и снятие параметра', async () => {
    api.fetchSharedWithMe.mockResolvedValue([item(13, 'План.png')]);
    renderTab('/files?tab=shared&file=12');
    await waitFor(() => expect(toast).toHaveBeenCalled());
    expect(JSON.stringify(toast.mock.calls[0][0])).toContain('Доступ к файлу закончился или отозван');
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent('/files?tab=shared'));
    expect(screen.getByTestId('location').textContent).not.toContain('file=');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(api.fetchDepartmentFileLink).not.toHaveBeenCalled();
  });

  it('пусто — «С вами пока ничем не поделились»', async () => {
    api.fetchSharedWithMe.mockResolvedValue([]);
    renderTab();
    expect(await screen.findByText('С вами пока ничем не поделились')).toBeInTheDocument();
  });

  it('403 на ссылке — тот же тост и перечитывание списка', async () => {
    const user = userEvent.setup();
    api.fetchSharedWithMe.mockResolvedValue([item(12, 'Схема.png')]);
    api.fetchDepartmentFileLink.mockRejectedValue({ isAxiosError: true, response: { status: 403, data: { detail: 'Department access denied' } } });
    renderTab();
    await user.click(await screen.findByRole('button', { name: 'Скачать' }));
    await waitFor(() => expect(toast).toHaveBeenCalled());
    expect(JSON.stringify(toast.mock.calls[0][0])).toContain('Доступ к файлу закончился или отозван');
    await waitFor(() => expect(api.fetchSharedWithMe).toHaveBeenCalledTimes(2));
    expect(api.downloadFileUrl).not.toHaveBeenCalled();
  });
});
