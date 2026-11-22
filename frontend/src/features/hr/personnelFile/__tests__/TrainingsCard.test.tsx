/**
 * Раздел «Обучение» (учёт по запросу ФД, этап C): сведения и договор видит
 * ведущий анкету, деньги — держатель «Зарплаты и премии»; при увольнении —
 * сумма к возмещению и передача удержания в бухгалтерию за месяц; правка
 * шлёт только изменённые поля, деньги без права не уходят вовсе.
 */
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { Training, TrainingList } from '@/api/personnelFile';
import { TrainingsCard } from '@/features/hr/personnelFile/TrainingsCard';
import { renderWithProviders } from '@/test/renderWithProviders';

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const api = vi.hoisted(() => ({
  list: vi.fn(), create: vi.fn(), patch: vi.fn(), remove: vi.fn(), invoice: vi.fn(),
  handOver: vi.fn(), withdraw: vi.fn(),
}));
vi.mock('@/api/personnelFile', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/personnelFile')>()),
  fetchTrainings: api.list,
  createTraining: api.create,
  patchTraining: api.patch,
  deleteTraining: api.remove,
  refreshTrainingInvoice: api.invoice,
  handOverTraining: api.handOver,
  withdrawTraining: api.withdraw,
}));

const base: Training = {
  id: 4, employee_id: 7, course: 'Сварщик НАКС', organization: 'УЦ «Профи»',
  date_from: '2026-01-10', date_to: '2026-01-20', document: 'Св-во № 15', note: '',
  agreement_number: '17', agreement_date: '2026-01-05', workoff_from: '2026-01-01',
  workoff_to: '2026-12-31', refund_rule: 'pro_rata', refund_rule_label: 'Пропорционально недоработанному сроку',
  money_hidden: true,
};

const withMoney = (over: Partial<Training> = {}): Training => ({
  ...base, money_hidden: false, cost: '120000.00', payer: 'company', payer_label: 'Компания',
  company_share: '100.00', company_cost: '120000.00', payment: 'invoice', payment_label: 'Счёт учебного центра',
  invoice: { number: 'СЧ-2026-000015', status: 'paid', status_label: 'Оплачено', amount: '120000.00', paid: '120000.00', checked_at: null },
  refund: { on: '2026-03-31', amount: '90410.96', dismissed: true },
  payroll: { reimbursement: null, refund: null }, payroll_available: true, ...over,
});

const list = (items: Training[], over: Partial<TrainingList> = {}): TrainingList => ({
  items, sees_money: true, edits_money: true, payroll_available: true, ...over,
});

const currentMonth = () => {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
};

describe('TrainingsCard', () => {
  beforeEach(() => {
    Object.values(api).forEach((fn) => fn.mockReset());
    api.list.mockResolvedValue(list([withMoney()]));
  });

  it('держателю денег: договор, стоимость, счёт и сумма к возмещению при увольнении', async () => {
    renderWithProviders(<TrainingsCard employeeId={7} canEdit />);
    expect(await screen.findByText('Сварщик НАКС')).toBeInTheDocument();
    expect(screen.getByText(/Договор обучения № 17/)).toBeInTheDocument();
    expect(screen.getByText(/Стоимость 120 000 ₸ · оплачивает: компания/)).toBeInTheDocument();
    expect(screen.getByText(/Счёт СЧ-2026-000015 — Оплачено/)).toBeInTheDocument();
    expect(screen.getByText('К возмещению при увольнении 31.03.2026: 90 410,96 ₸')).toBeInTheDocument();
  });

  it('удержание при увольнении передаётся в бухгалтерию за месяц', async () => {
    const user = userEvent.setup();
    api.handOver.mockResolvedValue(withMoney());
    renderWithProviders(<TrainingsCard employeeId={7} canEdit />);
    await user.click(await screen.findByRole('button', { name: 'Передать удержание в бухгалтерию' }));
    await waitFor(() => expect(api.handOver).toHaveBeenCalledWith(7, 4, 'refund', currentMonth()));
  });

  it('позиция ждёт начисления — её можно отозвать, кнопки передачи нет', async () => {
    const user = userEvent.setup();
    api.list.mockResolvedValue(list([withMoney({ payroll: { reimbursement: null, refund: {
      item_id: 9, status: 'handed', month: '2026-04-01', month_label: 'апрель 2026', amount: '90410.96',
      accrued_at: null, actual_amount: null } } })]));
    api.withdraw.mockResolvedValue(withMoney());
    renderWithProviders(<TrainingsCard employeeId={7} canEdit />);
    expect(await screen.findByText(/Удержание · апрель 2026/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Передать удержание в бухгалтерию' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Отозвать' }));
    await waitFor(() => expect(api.withdraw).toHaveBeenCalledWith(7, 4, 'refund'));
  });

  it('без права на деньги: ни сумм, ни полей оплаты; в запрос уходят только сведения', async () => {
    const user = userEvent.setup();
    api.list.mockResolvedValue(list([base], { sees_money: false, edits_money: false }));
    api.create.mockResolvedValue(base);
    renderWithProviders(<TrainingsCard employeeId={7} canEdit />);
    await screen.findByText('Сварщик НАКС');
    // Ни строки стоимости, ни суммы к возмещению (подсказка о праве — есть).
    expect(screen.queryByText(/Стоимость \d/)).not.toBeInTheDocument();
    expect(screen.queryByText(/К возмещению/)).not.toBeInTheDocument();
    expect(screen.getByText(/видит держатель права «Зарплата и премия»/)).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Добавить' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).queryByText('Стоимость и оплата')).not.toBeInTheDocument();
    await user.type(within(dialog).getByLabelText('Курс, программа *'), 'Охрана труда');
    await user.click(within(dialog).getByRole('button', { name: 'Сохранить' }));
    await waitFor(() => expect(api.create).toHaveBeenCalledWith(7, {
      course: 'Охрана труда', refund_rule: 'pro_rata',
    }));
  });

  it('правка шлёт только изменённые поля', async () => {
    const user = userEvent.setup();
    api.patch.mockResolvedValue(withMoney());
    renderWithProviders(<TrainingsCard employeeId={7} canEdit />);
    await user.click(await screen.findByRole('button', { name: 'Изменить' }));
    const dialog = await screen.findByRole('dialog');
    const documentInput = within(dialog).getByLabelText('Документ (сертификат, свидетельство)');
    await user.clear(documentInput);
    await user.type(documentInput, 'Св-во № 15/1');
    await user.click(within(dialog).getByRole('button', { name: 'Сохранить' }));
    await waitFor(() => expect(api.patch).toHaveBeenCalledWith(7, 4, { document: 'Св-во № 15/1' }));
  });
});
