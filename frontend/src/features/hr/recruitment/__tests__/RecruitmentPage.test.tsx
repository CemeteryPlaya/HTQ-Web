/**
 * «Рекрутинг»: реестр вакансий (принято x из N, заказчик, рекрутер, статус),
 * переход в карточку вакансии, заявка на подбор — окном «Создать задачу» с
 * типом «Подбор сотрудника», настройки — только у права на удаление, вкладка
 * кандидатов и анкета по адресу `?candidate=`.
 */
import React from 'react';
import { Route, Routes } from 'react-router-dom';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { Vacancy, VacancyPage } from '@/api/recruitment';
import RecruitmentPage from '@/features/hr/recruitment/RecruitmentPage';
import { renderWithProviders } from '@/test/renderWithProviders';

vi.mock('@/components/hr/HRLayout', () => ({
  default: ({ title, children }: { title: string; children: React.ReactNode }) => (
    <div><h1>{title}</h1>{children}</div>
  ),
}));
vi.mock('@/components/tasks/CreateTaskModal', () => ({
  CreateTaskModal: ({ open, defaultType }: { open: boolean; defaultType?: string }) => (
    open ? <div data-testid="create-task">{defaultType}</div> : null
  ),
}));
vi.mock('@/components/files/FilesPanel', () => ({ FilesPanel: () => <div data-testid="files" /> }));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const perms = vi.hoisted(() => ({ flags: new Set<string>() }));
vi.mock('@/hooks/usePermissions', () => ({
  usePermissions: () => ({ can: (node: string, flag: string) => perms.flags.has(`${node}:${flag}`) }),
}));

const api = vi.hoisted(() => ({ vacancies: vi.fn(), candidates: vi.fn(), candidate: vi.fn() }));
vi.mock('@/api/recruitment', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/recruitment')>()),
  fetchVacancies: api.vacancies,
  fetchCandidates: api.candidates,
  fetchCandidate: api.candidate,
}));

const STAGES = { new: 2, reviewed: 0, interview: 1, offer: 0, hired: 1, rejected: 0 };

const vacancy = (over: Partial<Vacancy> = {}): Vacancy => ({
  id: 12, title: 'Инженер ПТО', position_id: 9, position_title: 'Инженер ПТО', department_id: 3,
  department_name: 'Стройка', headcount: 2, hired: 1, stages: STAGES, candidates: 4,
  status: 'open', status_label: 'Открыта', close_reason: '', close_reason_label: '',
  desired_start: '2030-03-01', requested_by: 18, requested_by_name: 'Стройков Бекзат',
  recruiter_id: null, recruiter_name: null, task: { id: 40, key: 'HTQ-40', status: 'todo' },
  opened_at: '2026-11-22', closed_at: null, ...over,
});

const page = (items: Vacancy[]): VacancyPage => ({
  items, total: items.length, truncated: false, counts: { active: items.length, closed: 0, all: items.length },
});

function renderPage(route = '/hr/recruitment') {
  return renderWithProviders(
    <Routes>
      <Route path="/hr/recruitment" element={<RecruitmentPage />} />
      <Route path="/hr/recruitment/vacancies/:id" element={<div>карточка вакансии</div>} />
    </Routes>,
    { route },
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  perms.flags = new Set(['hr.recruitment:view', 'hr.recruitment:edit']);
  api.vacancies.mockResolvedValue(page([vacancy()]));
  api.candidates.mockResolvedValue({ items: [], total: 0, truncated: false });
});

describe('RecruitmentPage', () => {
  it('показывает вакансию с ходом подбора и ведёт в её карточку', async () => {
    renderPage();
    expect(await screen.findByText('Инженер ПТО')).toBeInTheDocument();
    expect(screen.getByText('1 / 2')).toBeInTheDocument();
    expect(screen.getByText('Стройков Бекзат')).toBeInTheDocument();
    expect(screen.getByText('рекрутер не назначен')).toBeInTheDocument();
    expect(screen.getByText('Открыта')).toBeInTheDocument();
    expect(api.vacancies).toHaveBeenCalledWith({ status: 'active', q: '' });

    await userEvent.click(screen.getByText('Инженер ПТО'));
    expect(await screen.findByText('карточка вакансии')).toBeInTheDocument();
  });

  it('заявка на подбор — окно задачи с типом «Подбор сотрудника»', async () => {
    renderPage();
    await userEvent.click(await screen.findByRole('button', { name: /Заявка на подбор/ }));
    expect(screen.getByTestId('create-task')).toHaveTextContent('recruitment');
  });

  it('настройки — только руководителю кадровой службы', async () => {
    renderPage();
    await screen.findByText('Инженер ПТО');
    expect(screen.queryByRole('button', { name: /Настройки/ })).not.toBeInTheDocument();
    perms.flags.add('hr.recruitment:delete');
    renderPage();
    expect(await screen.findByRole('button', { name: /Настройки/ })).toBeInTheDocument();
  });

  it('пустой реестр объясняет, откуда берутся вакансии', async () => {
    api.vacancies.mockResolvedValue(page([]));
    renderPage();
    expect(await screen.findByText(/руководитель ставит задачу «Подбор сотрудника»/)).toBeInTheDocument();
  });

  it('вкладка кандидатов и анкета по адресу ?candidate=', async () => {
    api.candidates.mockResolvedValue({
      items: [{ id: 5, full_name: 'Серикбаев Нурлан', vacancy_title: 'Инженер ПТО', status: 'interview',
        phone: '+7 701 555 11 22', source: 'hh' }],
      total: 1, truncated: false,
    });
    api.candidate.mockResolvedValue({
      id: 5, vacancy_id: 12, vacancy_title: 'Инженер ПТО', last_name: 'Серикбаев', first_name: 'Нурлан',
      middle_name: '', full_name: 'Серикбаев Нурлан', phone: '+7 701 555 11 22', email: '', source: 'hh',
      source_label: 'hh.kz', status: 'interview', status_label: 'Собеседование', notes: '', cover_letter: '',
      pd_consent_at: '2026-11-22T10:00:00Z', interview_at: '2030-03-05T05:30:00Z', interview_place: '',
      interviewer_id: 18, interviewer_name: 'Стройков Бекзат', interview_task_id: 41, start_date: null,
      onboarding_task_id: null, employee_id: null, employee_name: null, rejection_reason: '',
      applied_at: '2026-11-22T10:00:00Z', status_changed_at: null, events: [],
    });
    renderPage('/hr/recruitment?tab=candidates');
    await userEvent.click(await screen.findByText('Серикбаев Нурлан'));
    await waitFor(() => expect(api.candidate).toHaveBeenCalledWith(5));
    expect(await screen.findByRole('button', { name: /Сменить этап/ })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'задача' })).toHaveAttribute('href', '/tasks/41');
  });
});
