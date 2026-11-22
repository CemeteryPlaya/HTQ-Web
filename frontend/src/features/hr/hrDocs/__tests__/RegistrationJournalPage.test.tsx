/**
 * «Журнал регистрации»: записи журнала с аннулированными и пропусками,
 * переход между журналами, объяснение для кадровика с областью отдела и
 * настройки журнала у руководителя кадровой службы.
 */
import React from 'react';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { HrDocsSettings, JournalSetting, RegistrationJournalData } from '@/api/hrDocs';
import RegistrationJournalPage from '@/features/hr/hrDocs/RegistrationJournalPage';
import { renderWithProviders } from '@/test/renderWithProviders';

vi.mock('@/components/hr/HRLayout', () => ({
  default: ({ title, children }: { title: string; children: React.ReactNode }) => (
    <div><h1>{title}</h1>{children}</div>
  ),
}));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const api = vi.hoisted(() => ({ settings: vi.fn(), journal: vi.fn(), put: vi.fn(), download: vi.fn() }));
vi.mock('@/api/hrDocs', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/hrDocs')>()),
  fetchHrDocsSettings: api.settings,
  fetchRegistrationJournal: api.journal,
  putHrDocsSettings: api.put,
  downloadRegistrationJournal: api.download,
}));

const journal = (code: JournalSetting['code'], title: string, index: string, visible = true): JournalSetting => ({
  code, title, index, default_index: index, default_title: title, visible,
  storage: '5 лет (п. 12 пп. 3 Перечня № 279-НҚ)',
  node: code === 'personnel' ? 'hr.orders' : 'hr.incentives',
});

const settings = (over: Partial<HrDocsSettings> = {}): HrDocsSettings => ({
  journals: [journal('personnel', 'Приказы по личному составу', 'к', false),
    journal('incentive', 'Поощрения', 'п'), journal('discipline', 'Взыскания', 'в')],
  can_edit: false, can_view_journals: true, ...over,
});

const data = (over: Partial<RegistrationJournalData> = {}): RegistrationJournalData => ({
  ...journal('incentive', 'Поощрения', 'п'), year: new Date().getFullYear(), base: 0, last: 4,
  rows: [
    { id: 1, seq: 1, number: '1-п', reg_date: '2026-11-02', doc: 'bonuses', object_id: 7,
      url: '/hr/bonuses/7', title: 'Премия (по KPI) — Сейтов Айдар', employee_id: 5,
      employee_name: 'Сейтов Айдар', personnel_number: '00123', manual: false,
      annulled_at: '2026-11-03T10:00:00+05:00', annul_reason: 'Ошибка в сумме' },
    { id: 2, seq: 4, number: '4-п', reg_date: '2026-11-04', doc: 'awards', object_id: 3,
      url: '/hr/awards/3', title: 'Почётная грамота — Сейтов Айдар', employee_id: 5,
      employee_name: 'Сейтов Айдар', personnel_number: null, manual: true,
      annulled_at: null, annul_reason: '' },
  ],
  gaps: [2, 3], gaps_count: 2, ...over,
});

describe('RegistrationJournalPage', () => {
  beforeEach(() => {
    api.settings.mockReset().mockResolvedValue(settings());
    api.journal.mockReset().mockResolvedValue(data());
    api.put.mockReset();
    api.download.mockReset().mockResolvedValue(undefined);
  });

  it('журнал из адреса: записи, аннулированный номер, пропуски', async () => {
    renderWithProviders(<RegistrationJournalPage />, { route: '/hr/registration-journal?journal=incentive' });
    expect(await screen.findByText('Почётная грамота — Сейтов Айдар')).toBeInTheDocument();
    expect(api.journal).toHaveBeenCalledWith('incentive', new Date().getFullYear());
    expect(screen.getByText(/аннулирован 03\.11\.2026: Ошибка в сумме/)).toBeInTheDocument();
    expect(screen.getByText('номер задан вручную')).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('Пропущены номера: 2, 3');
    // Журнал, документы которого вызывающий не видит, в переключателе не показан.
    const nav = screen.getByRole('navigation', { name: 'Журналы' });
    expect(within(nav).queryByText(/Приказы по личному составу/)).not.toBeInTheDocument();
  });

  it('переключение журнала перечитывает его', async () => {
    const user = userEvent.setup();
    renderWithProviders(<RegistrationJournalPage />, { route: '/hr/registration-journal' });
    await screen.findByText('Почётная грамота — Сейтов Айдар');
    await user.click(screen.getByRole('button', { name: /Взыскания/ }));
    await waitFor(() => expect(api.journal).toHaveBeenLastCalledWith('discipline', new Date().getFullYear()));
  });

  it('область отдела — объяснение вместо журнала', async () => {
    api.settings.mockResolvedValue(settings({ can_view_journals: false }));
    renderWithProviders(<RegistrationJournalPage />, { route: '/hr/registration-journal' });
    expect(await screen.findByText(/ведут на всю компанию/)).toBeInTheDocument();
    expect(api.journal).not.toHaveBeenCalled();
  });

  it('руководитель меняет индекс и последний бумажный номер', async () => {
    const user = userEvent.setup();
    api.settings.mockResolvedValue(settings({ can_edit: true }));
    api.put.mockResolvedValue(settings({ can_edit: true }));
    renderWithProviders(<RegistrationJournalPage />, { route: '/hr/registration-journal?journal=incentive' });
    await screen.findByText('Почётная грамота — Сейтов Айдар');
    const index = screen.getByLabelText('Индекс');
    await user.clear(index);
    await user.type(index, 'пр');
    await user.type(screen.getByLabelText(/Последний номер на бумаге/), '20');
    await user.click(screen.getByRole('button', { name: 'Сохранить' }));
    await waitFor(() => expect(api.put).toHaveBeenCalledWith({
      incentive: { index: 'пр', title: 'Поощрения', start: { year: new Date().getFullYear(), number: 20 } },
    }));
  });
});
