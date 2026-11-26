/**
 * Реестр «Личные дела»: фильтры с числами (в том числе путь дела после
 * увольнения), фильтр из адреса — на «К передаче в архив» ведёт ссылка
 * утренней сводки, — состояние дела в статусе и журнал учёта в xlsx.
 */
import React from 'react';
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { PersonnelFileRow } from '@/api/personnelFile';
import PersonnelFilesPage from '@/features/hr/personnelFile/PersonnelFilesPage';
import { renderWithProviders } from '@/test/renderWithProviders';

vi.mock('@/components/hr/HRLayout', () => ({
  default: ({ title, children }: { title: string; children: React.ReactNode }) => (
    <div><h1>{title}</h1>{children}</div>
  ),
}));
const api = vi.hoisted(() => ({ fetch: vi.fn(), journal: vi.fn() }));
vi.mock('@/api/personnelFile', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/personnelFile')>()),
  fetchPersonnelFiles: api.fetch,
  downloadPersonnelFilesJournal: api.journal,
}));
vi.mock('@/hooks/usePermissions', () => ({ usePermissions: () => ({ can: () => false }) }));

const row = (over: Partial<PersonnelFileRow>): PersonnelFileRow => ({
  employee_id: 1, full_name: 'Сейтов Айдар', personnel_number: null, position_title: 'Кладовщик',
  department_name: 'Склад', site_id: null, site_name: null,
  status: 'active', dismissed: false, termination_date: null,
  number: null, opened_at: '2025-03-03', closed_at: null, handed_to_archive_at: null,
  archive_state: 'open', archive_due_at: null, archive_due: false, storage_permanent: false,
  categories: [], missing: 0, present: 5, ...over,
});

const ROWS = [
  row({}),
  row({ employee_id: 2, full_name: 'Нуров Ербол', dismissed: true, status: 'terminated',
    termination_date: '2026-09-01', archive_state: 'to_close' }),
  row({ employee_id: 3, full_name: 'Оспанов Бекзат', dismissed: true, status: 'terminated',
    termination_date: '2024-05-01', closed_at: '2024-05-02', archive_state: 'closed',
    archive_due: true, archive_due_at: '2025-05-02', number: 'ЛД-7' }),
  row({ employee_id: 4, full_name: 'Ахметова Дана', dismissed: true, status: 'terminated',
    termination_date: '2023-01-10', closed_at: '2023-01-10', handed_to_archive_at: '2024-02-01',
    archive_state: 'archived', storage_permanent: true }),
];

describe('PersonnelFilesPage', () => {
  beforeEach(() => {
    api.fetch.mockReset().mockResolvedValue(ROWS);
    api.journal.mockReset().mockResolvedValue(undefined);
  });

  it('фильтр из адреса: «К передаче в архив» — только дела, которым пора', async () => {
    renderWithProviders(<PersonnelFilesPage />, { route: '/hr/personnel-files?filter=archive_due' });

    expect(await screen.findByText('Оспанов Бекзат')).toBeInTheDocument();
    expect(screen.queryByText('Сейтов Айдар')).not.toBeInTheDocument();
    expect(screen.queryByText('Нуров Ербол')).not.toBeInTheDocument();
    expect(screen.getByRole('radio', { name: /К передаче в архив\s*1/ })).toBeChecked();
    expect(screen.getAllByText('закрыто 02.05.2024 — пора в архив').length).toBeGreaterThan(0);
  });

  it('путь дела после увольнения — фильтрами с числами', async () => {
    const user = userEvent.setup();
    renderWithProviders(<PersonnelFilesPage />, { route: '/hr/personnel-files' });

    expect(await screen.findByText('Сейтов Айдар')).toBeInTheDocument();
    await user.click(screen.getByRole('radio', { name: /К закрытию\s*1/ }));
    expect(screen.getByText('Нуров Ербол')).toBeInTheDocument();
    expect(screen.getAllByText('дело не закрыто').length).toBeGreaterThan(0);
    expect(screen.queryByText('Сейтов Айдар')).not.toBeInTheDocument();

    await user.click(screen.getByRole('radio', { name: /В архиве\s*1/ }));
    expect(screen.getByText('Ахметова Дана')).toBeInTheDocument();
    expect(screen.getAllByText('в архиве с 01.02.2024').length).toBeGreaterThan(0);
    // Срок хранения — «Постоянно» у дела с наградой.
    expect(screen.getByText('Постоянно')).toBeInTheDocument();
  });

  it('ЦО и объекты — отдельным переключателем, объект — из адреса (25.11)', async () => {
    const user = userEvent.setup();
    api.fetch.mockResolvedValue([
      ...ROWS,
      row({ employee_id: 5, full_name: 'Валиев Руслан', site_id: 2, site_name: 'Аккудук' }),
      row({ employee_id: 6, full_name: 'Гусев Олег', site_id: 3, site_name: 'Экибастузская ГРЭС-2',
        missing: 2 }),
    ]);
    renderWithProviders(<PersonnelFilesPage />, { route: '/hr/personnel-files?placement=site&site=2' });

    expect(await screen.findByText('Валиев Руслан')).toBeInTheDocument();
    expect(screen.queryByText('Гусев Олег')).not.toBeInTheDocument();
    expect(screen.queryByText('Сейтов Айдар')).not.toBeInTheDocument();
    expect(screen.getByText('Кладовщик · Склад · Аккудук')).toBeInTheDocument();
    // Числа: «Работающие» — с учётом объекта, «Объекты» — с учётом «Работающих».
    expect(screen.getByRole('radio', { name: /Работающие\s*1/ })).toBeChecked();
    expect(screen.getByRole('radio', { name: /Объекты\s*2/ })).toBeChecked();
    expect(screen.getByRole('radio', { name: /ЦО\s*1/ })).toBeInTheDocument();

    await user.selectOptions(screen.getByLabelText('Объект'), '');
    expect(screen.getByText('Гусев Олег')).toBeInTheDocument();
    await user.click(screen.getByRole('radio', { name: /ЦО/ }));
    expect(screen.getByText('Сейтов Айдар')).toBeInTheDocument();
    expect(screen.queryByText('Валиев Руслан')).not.toBeInTheDocument();
  });

  it('журнал учёта выгружается одной кнопкой', async () => {
    const user = userEvent.setup();
    renderWithProviders(<PersonnelFilesPage />, { route: '/hr/personnel-files' });

    await user.click(await screen.findByRole('button', { name: /Журнал учёта/ }));
    expect(api.journal).toHaveBeenCalledWith('Журнал учёта личных дел.xlsx');
  });
});
