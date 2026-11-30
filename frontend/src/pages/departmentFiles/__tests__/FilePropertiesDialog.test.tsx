/**
 * Окно «Свойства» файла отдела (спека волны 2, §2.5 п.3, AC-6…AC-10).
 */
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import FilePropertiesDialog from '@/pages/departmentFiles/FilePropertiesDialog';
import { renderWithProviders } from '@/test/renderWithProviders';
import type { DepartmentFileDetail } from '@/types/fileManager';

const api = vi.hoisted(() => ({
  fetchDepartmentFile: vi.fn(),
  updateDepartmentFile: vi.fn(),
  listFileShares: vi.fn(),
  shareFileWithUsers: vi.fn(),
  createFileShareLink: vi.fn(),
  revokeFileShare: vi.fn(),
  searchShareRecipients: vi.fn(),
}));
vi.mock('@/api/fileManager', () => api);

const toast = vi.hoisted(() => vi.fn());
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast, dismiss: vi.fn(), toasts: [] }) }));

function detail(overrides: Partial<DepartmentFileDetail> = {}): DepartmentFileDetail {
  return {
    id: 12,
    folder: 7,
    file_folder: null,
    name: 'отчёт.final.pdf',
    file: '3f0c1a7e-0000-0000-0000-000000000001',
    file_url: '/api/media/v1/files/3f0c1a7e-0000-0000-0000-000000000001',
    file_size: 1536,
    mime_type: 'application/pdf',
    uploaded_by: 3,
    uploaded_by_name: 'Руслан Амиров',
    description: 'Квартальный отчёт',
    created_at: '2026-08-01T10:00:00Z',
    updated_at: '2026-09-15T12:30:00Z',
    extension: 'pdf',
    department_name: 'ИТ',
    file_folder_name: null,
    can_edit: true,
    can_share: false,
    shares: [],
    ...overrides,
  };
}

function renderDialog() {
  return renderWithProviders(<FilePropertiesDialog fileId={12} open onOpenChange={vi.fn()} />);
}

beforeEach(() => {
  api.fetchDepartmentFile.mockReset();
  api.updateDepartmentFile.mockReset();
  toast.mockReset();
});

describe('FilePropertiesDialog', () => {
  it('показывает имя, тип, расширение, размер, отдел, «Корень отдела», загрузившего и две даты', async () => {
    api.fetchDepartmentFile.mockResolvedValue(detail());
    renderDialog();
    const dialog = await screen.findByRole('dialog');
    expect(await within(dialog).findByText('отчёт.final.pdf')).toBeInTheDocument();
    expect(api.fetchDepartmentFile).toHaveBeenCalledWith(12);
    expect(within(dialog).getByText(/application\/pdf/)).toBeInTheDocument();
    expect(within(dialog).getByText(/PDF/)).toBeInTheDocument();
    expect(within(dialog).getByText('1.5 КБ')).toBeInTheDocument();
    expect(within(dialog).getByText('ИТ')).toBeInTheDocument();
    expect(within(dialog).getByText('Корень отдела')).toBeInTheDocument();
    expect(within(dialog).getByText('Руслан Амиров')).toBeInTheDocument();
    expect(within(dialog).getByText('Загружен')).toBeInTheDocument();
    expect(within(dialog).getByText('Изменён')).toBeInTheDocument();
    expect(within(dialog).getByText(/01\.08\.2026/)).toBeInTheDocument();
    expect(within(dialog).getByText(/15\.09\.2026/)).toBeInTheDocument();
  });

  it('папка файла показана по имени', async () => {
    api.fetchDepartmentFile.mockResolvedValue(detail({ file_folder: 4, file_folder_name: 'Регламенты' }));
    renderDialog();
    expect(await screen.findByText('Регламенты')).toBeInTheDocument();
    expect(screen.queryByText('Корень отдела')).toBeNull();
  });

  it('правка описания сохраняет и инвалидирует список', async () => {
    const user = userEvent.setup();
    const saved = detail({ description: 'Новое описание', updated_at: '2026-11-30T09:00:00Z' });
    // Сервер после сохранения отдаёт новое описание и на перечитывании карточки.
    api.fetchDepartmentFile.mockResolvedValueOnce(detail()).mockResolvedValue(saved);
    api.updateDepartmentFile.mockResolvedValue(saved);
    const { queryClient } = renderDialog();
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries');

    const field = await screen.findByRole('textbox', { name: 'Описание' });
    await user.clear(field);
    await user.type(field, 'Новое описание');
    await user.click(screen.getByRole('button', { name: 'Сохранить' }));

    await waitFor(() => expect(api.updateDepartmentFile).toHaveBeenCalledWith(12, { description: 'Новое описание' }));
    await waitFor(() => expect(screen.getByRole('textbox', { name: 'Описание' })).toHaveValue('Новое описание'));
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['department-files'] });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['department-file', 12] });
    expect(toast).toHaveBeenCalled();
  });

  it('2001 символ — «Сохранить» выключена', async () => {
    api.fetchDepartmentFile.mockResolvedValue(detail());
    renderDialog();
    const field = await screen.findByRole('textbox', { name: 'Описание' });
    fireEvent.change(field, { target: { value: 'я'.repeat(2001) } });
    const save = screen.getByRole('button', { name: 'Сохранить' });
    expect(save).toBeDisabled();
    fireEvent.click(save);
    expect(api.updateDepartmentFile).not.toHaveBeenCalled();
    expect(screen.getByText('2001 / 2000')).toBeInTheDocument();

    fireEvent.change(field, { target: { value: 'я'.repeat(2000) } });
    expect(screen.getByRole('button', { name: 'Сохранить' })).toBeEnabled();
  });

  it('can_edit=false — поля правки нет', async () => {
    api.fetchDepartmentFile.mockResolvedValue(detail({ can_edit: false }));
    renderDialog();
    expect(await screen.findByText('Квартальный отчёт')).toBeInTheDocument();
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Сохранить' })).toBeNull();
  });

  it('ошибка сохранения — тост, текст не потерян', async () => {
    const user = userEvent.setup();
    api.fetchDepartmentFile.mockResolvedValue(detail());
    api.updateDepartmentFile.mockRejectedValue({
      isAxiosError: true,
      response: { status: 422, data: { detail: 'Описание не длиннее 2000 символов' } },
    });
    renderDialog();
    const field = await screen.findByRole('textbox', { name: 'Описание' });
    await user.clear(field);
    await user.type(field, 'Мой текст');
    await user.click(screen.getByRole('button', { name: 'Сохранить' }));

    await waitFor(() => expect(toast).toHaveBeenCalled());
    const payload = toast.mock.calls[0][0] as { description?: string; variant?: string };
    expect(payload.variant).toBe('destructive');
    expect(payload.description).toBe('Описание не длиннее 2000 символов');
    expect(screen.getByRole('textbox', { name: 'Описание' })).toHaveValue('Мой текст');
  });
});

// Волна 2, п.7б: блок «Ссылки и доступы» и «Поделиться» — только при
// `can_share` (спека §2.6 п.3, AC-8).
describe('FilePropertiesDialog — доступы', () => {
  it('can_share=false — ни кнопки, ни блока; true — оба', async () => {
    api.fetchDepartmentFile.mockResolvedValueOnce(detail({ can_edit: false, can_share: false, shares: [] }));
    const first = renderDialog();
    expect(await screen.findByText('Квартальный отчёт')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Поделиться' })).toBeNull();
    expect(screen.queryByText('Ссылки и доступы')).toBeNull();
    first.unmount();

    api.fetchDepartmentFile.mockResolvedValueOnce(detail({
      can_share: true,
      shares: [{
        id: 501,
        kind: 'link',
        audience: 'anyone',
        user_id: null,
        user_name: null,
        created_by_name: 'Руслан Амиров',
        created_at: '2026-11-30T09:00:00Z',
        expires_at: '2026-12-07T09:00:00Z',
        download_count: 3,
        can_revoke: true,
      }],
    }));
    api.listFileShares.mockResolvedValue([]);
    renderDialog();
    expect(await screen.findByText('Ссылки и доступы')).toBeInTheDocument();
    expect(screen.getByText(/Ссылка: любому/)).toBeInTheDocument();
    expect(screen.getByText(/открытий: 3/)).toBeInTheDocument();
    // Только чтение: отзыв — в окне «Поделиться».
    expect(screen.queryByRole('button', { name: 'Отозвать' })).toBeNull();

    await userEvent.click(screen.getByRole('button', { name: 'Поделиться' }));
    expect(await screen.findByRole('tab', { name: 'Сотрудникам' })).toBeInTheDocument();
  });
});
