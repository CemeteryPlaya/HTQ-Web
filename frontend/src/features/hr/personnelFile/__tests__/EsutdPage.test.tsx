/**
 * Реестр «ЕСУТД: что внести»: отборы с числами, отметка прямо из строки,
 * без права правки — без отметок.
 */
import React from 'react';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { EsutdRow } from '@/api/personnelFile';
import EsutdPage from '@/features/hr/personnelFile/EsutdPage';
import { todayIso } from '@/features/hr/personnelFile/age';
import { renderWithProviders } from '@/test/renderWithProviders';

vi.mock('@/components/hr/HRLayout', () => ({
  default: ({ title, children }: { title: string; children: React.ReactNode }) => (
    <div><h1>{title}</h1>{children}</div>
  ),
}));
const api = vi.hoisted(() => ({ fetch: vi.fn(), mark: vi.fn() }));
vi.mock('@/api/personnelFile', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/personnelFile')>()),
  fetchEsutd: api.fetch,
  markEsutd: api.mark,
}));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const row = (over: Partial<EsutdRow>): EsutdRow => ({
  key: 'conclusion:1', kind: 'conclusion', employee_id: 5, employee_name: 'Сейтов Айдар',
  position_title: 'Кладовщик', department_name: 'Склад', contract_id: 1, amendment_id: null,
  document: 'Трудовой договор № 15 от 02.03.2026', rule: 'conclusion',
  label: 'Заключение договора', event_date: '2026-03-02', deadline: '2026-03-10',
  registered_at: null, status: 'pending', late: false, days: 5, ...over,
});

const ROWS = [
  row({ key: 'termination:2', kind: 'termination', employee_id: 6, employee_name: 'Нуров Ербол',
    contract_id: 2, document: 'Трудовой договор от 01.02.2024', label: 'Прекращение договора',
    status: 'overdue', late: true, days: 3 }),
  row({ key: 'conclusion:1', days: 1 }),
  row({ key: 'amendment:9', kind: 'amendment', amendment_id: 9, employee_id: 7,
    employee_name: 'Оспанов Бекзат', document: 'Допсоглашение № 1 от 01.11.2026',
    label: 'Продление договора', days: 10 }),
];

describe('EsutdPage', () => {
  beforeEach(() => {
    api.fetch.mockReset().mockResolvedValue({ items: ROWS, can_edit: true });
    api.mark.mockReset().mockResolvedValue({ personnel_number: null, contracts: [], esutd_pending: 0 });
  });

  it('отборы с числами: просрочено и срок на исходе', async () => {
    const user = userEvent.setup();
    renderWithProviders(<EsutdPage />, { route: '/hr/esutd' });

    expect(await screen.findByText('Нуров Ербол')).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: /Все\s*3/ })).toBeInTheDocument();
    await user.click(screen.getByRole('radio', { name: /Просрочено\s*1/ }));
    expect(screen.queryByText('Сейтов Айдар')).not.toBeInTheDocument();
    expect(screen.getAllByText(/Просрочено на 3 дн\./).length).toBeGreaterThan(0);

    await user.click(screen.getByRole('radio', { name: /Срок на исходе\s*1/ }));
    expect(screen.getByText('Сейтов Айдар')).toBeInTheDocument();
    expect(screen.queryByText('Оспанов Бекзат')).not.toBeInTheDocument();
  });

  it('отметка «Внесено» уходит по строке с датой', async () => {
    const user = userEvent.setup();
    renderWithProviders(<EsutdPage />, { route: '/hr/esutd' });

    const name = await screen.findByText('Оспанов Бекзат');
    const tableRow = name.closest('tr') as HTMLElement;
    // Кнопки две: под событием (узкий экран) и в колонке «Отметка» — в jsdom
    // стилей нет, видны обе; любая ведёт к той же отметке.
    await user.click(within(tableRow).getAllByRole('button', { name: 'Внесено в ЕСУТД' })[0]);
    await user.click(within(tableRow).getByRole('button', { name: 'Сохранить' }));
    await waitFor(() => expect(api.mark).toHaveBeenCalledWith(
      expect.objectContaining({ key: 'amendment:9', amendment_id: 9 }), todayIso()));
  });

  it('без права правки отметок нет', async () => {
    api.fetch.mockResolvedValue({ items: ROWS, can_edit: false });
    renderWithProviders(<EsutdPage />, { route: '/hr/esutd' });

    await screen.findByText('Нуров Ербол');
    expect(screen.queryByRole('button', { name: 'Внесено в ЕСУТД' })).not.toBeInTheDocument();
  });

  it('пустой реестр объясняет, что всё внесено', async () => {
    api.fetch.mockResolvedValue({ items: [], can_edit: true });
    renderWithProviders(<EsutdPage />, { route: '/hr/esutd' });
    expect(await screen.findByText(/Всё внесено/)).toBeInTheDocument();
  });
});
