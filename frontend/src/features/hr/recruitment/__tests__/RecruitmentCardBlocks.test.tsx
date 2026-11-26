/**
 * Блоки карточки задачи от рекрутинга: заявка (принято x из N, кандидаты по
 * этапам, короткий список), собеседование (резюме — панелью файлов) и выход
 * сотрудника (форма сотрудника по данным кандидата и связь с анкетой).
 */
import React from 'react';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { RecruitmentExtension } from '@/features/hr/recruitment/card/RecruitmentCardBlocks';
import { renderWithProviders } from '@/test/renderWithProviders';

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock('@/components/files/FilesPanel', () => ({
  FilesPanel: ({ ownerType, ownerId, readOnly }: { ownerType: string; ownerId: number; readOnly?: boolean }) => (
    <div data-testid="files">{ownerType}:{ownerId}:{readOnly ? 'ro' : 'rw'}</div>
  ),
}));
const created = vi.hoisted(() => ({ id: 0 }));
vi.mock('@/components/hr/EmployeeFormDialog', () => ({
  EmployeeFormDialog: ({ open, prefill, onCreated }: {
    open: boolean; prefill: { last_name?: string } | null; onCreated?: (e: { id: number }) => void;
  }) => (open ? (
    <div data-testid="employee-form">
      {prefill?.last_name}
      <button type="button" onClick={() => onCreated?.({ id: created.id })}>save-employee</button>
    </div>
  ) : null),
}));
const api = vi.hoisted(() => ({ link: vi.fn() }));
vi.mock('@/api/recruitment', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/recruitment')>()),
  linkEmployee: api.link,
}));

const STAGES = { new: 1, reviewed: 0, interview: 1, offer: 0, hired: 1, rejected: 2 };

const request = (over: Record<string, unknown> = {}) => ({
  type: 'recruitment', vacancy_id: 12, title: 'Инженер ПТО', position_title: 'Инженер ПТО',
  department_name: 'Стройка', headcount: 2, hired: 1, stages: STAGES, desired_start: '2030-03-01',
  status: 'open', close_reason: '', requirements: 'Опыт от 3 лет', requested_by_name: 'Стройков Бекзат',
  recruiter_name: null,
  shortlist: [{ id: 5, name: 'Серикбаев Нурлан', status: 'interview', interview_at: '2030-03-05T05:30:00Z', start_date: null }],
  can_open: false,
  ...over,
});

beforeEach(() => {
  vi.clearAllMocks();
  created.id = 0;
});

describe('блок заявки на подбор', () => {
  it('показывает ход подбора и короткий список, ссылку — только держателю права', () => {
    const { rerender } = renderWithProviders(
      <RecruitmentExtension extension={request()} taskId={1} />);
    expect(screen.getByText('Принято 1 из 2')).toBeInTheDocument();
    expect(screen.getByText('Серикбаев Нурлан')).toBeInTheDocument();
    expect(screen.getByText('ещё не назначен')).toBeInTheDocument();
    expect(screen.getByText('Отказ: 2')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /Рекрутинге/ })).not.toBeInTheDocument();

    rerender(<RecruitmentExtension extension={request({ can_open: true, shortlist: [] })} taskId={1} />);
    expect(screen.getByRole('link', { name: /Открыть в «Рекрутинге»/ }))
      .toHaveAttribute('href', '/hr/recruitment/vacancies/12');
    expect(screen.queryByText('Серикбаев Нурлан')).not.toBeInTheDocument();
  });

  it('укомплектованная — своим статусом', () => {
    renderWithProviders(<RecruitmentExtension
      extension={request({ status: 'closed', close_reason: 'filled', hired: 2 })} taskId={1} />);
    expect(screen.getByText('Укомплектована')).toBeInTheDocument();
  });
});

describe('блок собеседования', () => {
  it('резюме — панелью файлов только для чтения, если владелец его открывает', () => {
    const interview = {
      type: 'interview', application_id: 5, candidate: 'Серикбаев Нурлан', phone: '+7 701 555 11 22',
      vacancy_title: 'Инженер ПТО', interview_at: '2030-03-05T05:30:00Z', interview_place: 'Офис',
      interviewer_name: 'Стройков Бекзат', status: 'interview',
      resume_owner: { type: 'hr.application', id: 5 }, can_open: false,
    };
    const { rerender } = renderWithProviders(<RecruitmentExtension extension={interview} taskId={2} />);
    expect(screen.getByTestId('files')).toHaveTextContent('hr.application:5:ro');
    expect(screen.getByRole('link', { name: /\+7 701 555 11 22/ })).toHaveAttribute('href', 'tel:+7 701 555 11 22');

    rerender(<RecruitmentExtension extension={{ ...interview, resume_owner: null, phone: '' }} taskId={2} />);
    expect(screen.queryByTestId('files')).not.toBeInTheDocument();
  });
});

describe('блок выхода сотрудника', () => {
  const onboarding = (over: Record<string, unknown> = {}) => ({
    type: 'onboarding', application_id: 5, candidate: 'Серикбаев Нурлан', start_date: '2030-04-01',
    vacancy_title: 'Инженер ПТО', position_title: 'Инженер ПТО', department_name: 'Стройка',
    employee: null, can_create_employee: true,
    prefill: { last_name: 'Серикбаев', first_name: 'Нурлан', department_id: 3, position_id: 9,
      hire_date: '2030-04-01' },
    can_open: false, ...over,
  });

  it('заводит карточку по данным кандидата и связывает её с анкетой', async () => {
    created.id = 77;
    api.link.mockResolvedValue({});
    renderWithProviders(<RecruitmentExtension extension={onboarding()} taskId={3} />);
    await userEvent.click(screen.getByRole('button', { name: 'Создать карточку сотрудника' }));
    expect(screen.getByTestId('employee-form')).toHaveTextContent('Серикбаев');
    await userEvent.click(screen.getByRole('button', { name: 'save-employee' }));
    await waitFor(() => expect(api.link).toHaveBeenCalledWith(5, 77));
  });

  it('связанная карточка — ссылкой, без кнопки', () => {
    renderWithProviders(<RecruitmentExtension
      extension={onboarding({ employee: { id: 77, name: 'Серикбаев Нурлан' }, can_create_employee: false })}
      taskId={3} />);
    expect(screen.getByRole('link', { name: /Карточка сотрудника: Серикбаев Нурлан/ }))
      .toHaveAttribute('href', '/hr/employees/77');
    expect(screen.queryByRole('button', { name: 'Создать карточку сотрудника' })).not.toBeInTheDocument();
  });

  it('карточка без учётной записи — предупреждение, что войти не сможет', () => {
    renderWithProviders(<RecruitmentExtension
      extension={onboarding({ employee: { id: 77, name: 'Серикбаев Нурлан' }, can_create_employee: false,
        employee_has_account: false })}
      taskId={3} />);
    expect(screen.getByRole('note')).toHaveTextContent('сотрудник не сможет войти');
  });

  it('незнакомый тип хозяина — без блока', () => {
    const { container } = renderWithProviders(
      <RecruitmentExtension extension={{ type: 'unknown' }} taskId={4} />);
    expect(container).toBeEmptyDOMElement();
  });
});
