/**
 * Карточка вакансии: действия по состоянию и правам («Взять в работу» — пока
 * нет рекрутера, «Приостановить»/«Возобновить», «Открыть снова»), воронка
 * кандидатов по этапам, переход кандидата на следующий этап — диалогом этапа.
 */
import React from 'react';
import { Route, Routes } from 'react-router-dom';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { Candidate, VacancyDetail } from '@/api/recruitment';
import VacancyPage from '@/features/hr/recruitment/VacancyPage';
import { renderWithProviders } from '@/test/renderWithProviders';

vi.mock('@/components/hr/HRLayout', () => ({
  default: ({ title, children }: { title: string; children: React.ReactNode }) => (
    <div><h1>{title}</h1>{children}</div>
  ),
}));
vi.mock('@/components/files/FilesPanel', () => ({ FilesPanel: () => null }));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const perms = vi.hoisted(() => ({ flags: new Set<string>() }));
vi.mock('@/hooks/usePermissions', () => ({
  usePermissions: () => ({ can: (node: string, flag: string) => perms.flags.has(`${node}:${flag}`) }),
}));
vi.mock('@/api/hr', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/hr')>()),
  fetchEmployees: vi.fn(async () => [
    { id: 1, user_id: 18, full_name: 'Стройков Бекзат', department_name: 'Стройка' },
  ]),
}));
const api = vi.hoisted(() => ({ vacancy: vi.fn(), action: vi.fn(), stage: vi.fn() }));
vi.mock('@/api/recruitment', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/recruitment')>()),
  fetchVacancy: api.vacancy,
  vacancyAction: api.action,
  changeStage: api.stage,
}));

const candidate = (over: Partial<Candidate> = {}): Candidate => ({
  id: 5, vacancy_id: 12, vacancy_title: 'Инженер ПТО', last_name: 'Серикбаев', first_name: 'Нурлан',
  middle_name: '', full_name: 'Серикбаев Нурлан', phone: '+7 701 555 11 22', email: '', source: 'hh',
  source_label: 'hh.kz', status: 'reviewed', status_label: 'Рассмотрен', notes: '', cover_letter: '',
  pd_consent_at: null, interview_at: null, interview_place: '', interviewer_id: null,
  interviewer_name: null, interview_task_id: null, start_date: null, onboarding_task_id: null,
  employee_id: null, employee_name: null, rejection_reason: '', applied_at: null,
  status_changed_at: null, ...over,
});

const detail = (over: Partial<VacancyDetail> = {}): VacancyDetail => ({
  id: 12, title: 'Инженер ПТО', position_id: 9, position_title: 'Инженер ПТО', department_id: 3,
  department_name: 'Стройка', headcount: 2, hired: 0,
  stages: { new: 0, reviewed: 1, interview: 1, offer: 0, hired: 0, rejected: 0 }, candidates: 2,
  status: 'open', status_label: 'Открыта', close_reason: '', close_reason_label: '',
  desired_start: '2030-03-01', requested_by: 18, requested_by_name: 'Стройков Бекзат',
  recruiter_id: null, recruiter_name: null, task: { id: 40, key: 'HTQ-40', status: 'todo' },
  opened_at: '2026-11-22', closed_at: null, requirements: 'Опыт от 3 лет', description: '',
  applications: [
    candidate(),
    candidate({ id: 6, full_name: 'Ахметова Дана', status: 'interview',
      interview_at: '2030-03-05T05:30:00Z' }),
  ],
  ...over,
});

function renderPage() {
  return renderWithProviders(
    <Routes>
      <Route path="/hr/recruitment/vacancies/:id" element={<VacancyPage />} />
    </Routes>,
    { route: '/hr/recruitment/vacancies/12' },
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  perms.flags = new Set(['hr.recruitment:view', 'hr.recruitment:create', 'hr.recruitment:edit']);
  api.vacancy.mockResolvedValue(detail());
  api.action.mockResolvedValue(detail({ recruiter_id: 30, recruiter_name: 'Подборова Алия' }));
});

describe('VacancyPage', () => {
  it('показывает вакансию, задачу и воронку по этапам', async () => {
    renderPage();
    expect(await screen.findByRole('heading', { name: 'Инженер ПТО' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Задача HTQ-40/ })).toHaveAttribute('href', '/tasks/40');
    expect(screen.getByText('0 из 2')).toBeInTheDocument();
    expect(screen.getByText('Опыт от 3 лет')).toBeInTheDocument();
    const interview = screen.getByText('Ахметова Дана').closest('li')!;
    expect(within(interview).getByText(/2030/)).toBeInTheDocument();
  });

  it('где работать (26.11): объект вакансии, без объекта — ЦО', async () => {
    api.vacancy.mockResolvedValue(detail({ site_id: 4, site_name: 'Аккудук' }));
    const { unmount } = renderPage();
    const where = (await screen.findByText('Где работать')).closest('div')!;
    expect(within(where).getByText('Аккудук')).toBeInTheDocument();
    unmount();

    api.vacancy.mockResolvedValue(detail());
    renderPage();
    const office = (await screen.findByText('Где работать')).closest('div')!;
    expect(within(office).getByText('Центральный офис')).toBeInTheDocument();
  });

  it('«Взять в работу» — пока нет рекрутера', async () => {
    renderPage();
    await userEvent.click(await screen.findByRole('button', { name: /Взять в работу/ }));
    await waitFor(() => expect(api.action).toHaveBeenCalledWith(12, 'claim'));
  });

  it('действия зависят от состояния', async () => {
    api.vacancy.mockResolvedValue(detail({ status: 'on_hold', recruiter_id: 30, recruiter_name: 'Подборова Алия' }));
    renderPage();
    expect(await screen.findByRole('button', { name: 'Возобновить' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Приостановить' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Взять в работу/ })).not.toBeInTheDocument();
  });

  it('закрытую — только открыть снова; без права правки — без кнопок', async () => {
    api.vacancy.mockResolvedValue(detail({ status: 'closed', close_reason: 'filled' }));
    renderPage();
    expect(await screen.findByRole('button', { name: 'Открыть снова' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Закрыть' })).not.toBeInTheDocument();
    expect(screen.getByText('Укомплектована')).toBeInTheDocument();

    perms.flags = new Set(['hr.recruitment:view']);
    api.vacancy.mockResolvedValue(detail());
    renderPage();
    await screen.findAllByRole('heading', { name: 'Инженер ПТО' });
    expect(screen.queryAllByRole('button', { name: 'Приостановить' })).toHaveLength(0);
    expect(screen.queryAllByRole('button', { name: /→/ })).toHaveLength(0);
  });

  it('следующий этап — диалогом, собеседование требует время и проводящего', async () => {
    api.stage.mockResolvedValue({});
    renderPage();
    await userEvent.click(await screen.findByRole('button', { name: '→ Собеседование' }));
    const dialog = await screen.findByRole('dialog');
    const save = within(dialog).getByRole('button', { name: 'Сохранить' });
    expect(save).toBeDisabled();
    fireEvent.change(within(dialog).getByLabelText('Дата и время'), { target: { value: '2030-03-05T10:30' } });
    // Проводящий по умолчанию — автор заявки (18), когда список сотрудников пришёл.
    await waitFor(() => expect(save).toBeEnabled());
    await userEvent.click(save);
    await waitFor(() => expect(api.stage).toHaveBeenCalledWith(5, expect.objectContaining({
      status: 'interview', interview_at: new Date('2030-03-05T10:30').toISOString(),
      interviewer_id: 18,
    })));
  });
});
