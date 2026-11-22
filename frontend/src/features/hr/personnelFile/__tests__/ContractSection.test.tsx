/**
 * Раздел «Трудовой договор»: сроки ЕСУТД считает сервер, раздел их
 * показывает словами; «Внесено в ЕСУТД» ставит дату (по умолчанию сегодня);
 * срочному договору без даты окончания форма не даст уйти; без права правки
 * — только просмотр.
 */
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type {
  EmployeeContracts, EmploymentContract, EsutdState, PersonnelFile,
} from '@/api/personnelFile';
import { ContractSection } from '@/features/hr/personnelFile/ContractSection';
import { todayIso } from '@/features/hr/personnelFile/age';
import { renderWithProviders } from '@/test/renderWithProviders';

const api = vi.hoisted(() => ({
  fetch: vi.fn(), create: vi.fn(), patch: vi.fn(),
}));
vi.mock('@/api/personnelFile', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/personnelFile')>()),
  fetchContracts: api.fetch,
  createContract: api.create,
  patchContract: api.patch,
}));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const esutd = (over: Partial<EsutdState> = {}): EsutdState => ({
  rule: 'conclusion', label: 'Заключение договора', event_date: '2026-03-02',
  deadline: '2026-03-10', registered_at: null, status: 'pending', late: false, days: 2, ...over,
});

const contract = (over: Partial<EmploymentContract> = {}): EmploymentContract => ({
  id: 7, number: '15', signed_at: '2026-03-02', start_date: '2026-03-02',
  kind: 'indefinite', kind_label: 'На неопределённый срок', end_date: null,
  effective_end_date: null, probation_months: 3, employment_type: 'main',
  employment_type_label: 'Основное место работы', work_mode: 'on_site',
  work_mode_label: 'На рабочем месте работодателя', terminated_at: null,
  termination_basis: '', state: 'active', termination_from_dismissal: false,
  esutd: { conclusion: esutd(), termination: null }, amendments: [], can_delete: true, ...over,
});

const list = (contracts: EmploymentContract[]): EmployeeContracts => ({
  personnel_number: '00123', contracts, esutd_pending: contracts.length,
});

const file = (over: Partial<PersonnelFile> = {}) => ({
  hire_date: '2026-03-02', termination_date: null, can_edit: true, ...over,
}) as PersonnelFile;

describe('ContractSection', () => {
  beforeEach(() => {
    api.fetch.mockReset();
    api.create.mockReset().mockResolvedValue(list([contract()]));
    api.patch.mockReset().mockResolvedValue(list([contract()]));
  });

  it('новый договор: срочному нужна дата окончания, бессрочный уходит', async () => {
    api.fetch.mockResolvedValue(list([]));
    const user = userEvent.setup();
    renderWithProviders(<ContractSection data={file()} employeeId={5} />);

    expect(await screen.findByText(/Трудовой договор ещё не заведён/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Завести договор' }));
    const dialog = await screen.findByRole('dialog');
    // Даты подставлены из даты приёма.
    expect(within(dialog).getByLabelText('Дата начала работы')).toHaveValue('02.03.2026');

    await user.type(within(dialog).getByLabelText('Номер договора'), '15');
    await user.selectOptions(within(dialog).getByLabelText('Срок договора (ст. 30 ТК РК)'), 'fixed_term');
    await user.click(within(dialog).getByRole('button', { name: 'Сохранить' }));
    expect(within(dialog).getByRole('alert')).toHaveTextContent('укажите дату окончания');
    expect(api.create).not.toHaveBeenCalled();

    await user.selectOptions(within(dialog).getByLabelText('Срок договора (ст. 30 ТК РК)'), 'indefinite');
    await user.click(within(dialog).getByRole('button', { name: 'Сохранить' }));
    await waitFor(() => expect(api.create).toHaveBeenCalledWith(5, expect.objectContaining({
      number: '15', signed_at: '2026-03-02', start_date: '2026-03-02', kind: 'indefinite',
      end_date: null, employment_type: 'main', work_mode: 'on_site', esutd_registered_at: null,
    })));
  });

  it('срок ЕСУТД словами и отметка «Внесено» датой', async () => {
    api.fetch.mockResolvedValue(list([contract()]));
    const user = userEvent.setup();
    renderWithProviders(<ContractSection data={file()} employeeId={5} />);

    expect(await screen.findByText('Трудовой договор № 15 от 02.03.2026')).toBeInTheDocument();
    expect(screen.getByText('Внести до 10.03.2026 · осталось 2 дн.')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Внесено в ЕСУТД' }));
    expect(screen.getByLabelText('Дата внесения в ЕСУТД')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Сохранить' }));
    await waitFor(() => expect(api.patch).toHaveBeenCalledWith(5, 7, { esutd_registered_at: todayIso() }));
  });

  it('просрочка и уволенный с действующим договором', async () => {
    api.fetch.mockResolvedValue(list([contract({
      termination_from_dismissal: true,
      esutd: {
        conclusion: esutd({ status: 'registered', registered_at: '2026-03-04' }),
        termination: esutd({ rule: 'termination', label: 'Прекращение договора',
          event_date: '2026-11-02', deadline: '2026-11-05', status: 'overdue', days: 3, late: true }),
      },
    })]));
    renderWithProviders(<ContractSection data={file()} employeeId={5} />);

    expect(await screen.findByText('Внесено 04.03.2026')).toBeInTheDocument();
    expect(screen.getByText('Просрочено на 3 дн. — срок был 05.11.2026')).toBeInTheDocument();
    expect(screen.getByText(/Сотрудник уволен 02\.11\.2026, а договор не прекращён/)).toBeInTheDocument();
  });

  it('без права правки — только просмотр', async () => {
    api.fetch.mockResolvedValue(list([contract()]));
    renderWithProviders(<ContractSection data={file({ can_edit: false })} employeeId={5} />);

    await screen.findByText('Трудовой договор № 15 от 02.03.2026');
    expect(screen.queryByRole('button', { name: 'Завести договор' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Внесено в ЕСУТД' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Прекратить договор/ })).not.toBeInTheDocument();
  });
});
