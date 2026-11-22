/**
 * «Начисления»: позиции, итог по отбору, отметка «начислено» пачкой, отбор
 * месяцем из сводки, карточка позиции со снятием отметки (только с причиной)
 * и авансовым отчётом по командировке; у смотрящего (ФД) — без действий.
 */
import React from 'react';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { PayrollItem, PayrollItemDetail, PayrollList } from '@/api/payroll';
import PayrollPage from '@/features/payroll/PayrollPage';
import { renderWithProviders } from '@/test/renderWithProviders';

vi.mock('@/components/Header', () => ({ Header: () => null }));
vi.mock('@/components/Footer', () => ({ Footer: () => null }));
vi.mock('@/components/BackToProfile', () => ({ BackToProfile: () => null }));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const api = vi.hoisted(() => ({
  list: vi.fn(), one: vi.fn(), accrue: vi.fn(), unaccrue: vi.fn(), settle: vi.fn(), download: vi.fn(),
}));
vi.mock('@/api/payroll', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/payroll')>()),
  fetchPayrollItems: api.list,
  fetchPayrollItem: api.one,
  accruePayrollItems: api.accrue,
  unaccruePayrollItem: api.unaccrue,
  settlePayrollItem: api.settle,
  downloadPayrollItems: api.download,
}));

const item = (over: Partial<PayrollItem> = {}): PayrollItem => ({
  id: 1, source_app: 'hr', source_doc: 'bonuses', source_id: 7, source_url: '/hr/bonuses/7',
  purpose: 'bonus', purpose_label: 'Премия', direction: 'accrual', direction_label: 'Начисление',
  employee_id: 5, employee_name: 'Сейтов Айдар', personnel_number: '00123', department_id: 2,
  department_name: 'Склад', title: 'Премия (по KPI) — Сейтов Айдар', reg_number: '№ 1-п от 20.11.2026',
  amount: '150000.00', month: '2026-11-01', month_label: 'ноябрь 2026', status: 'handed', comment: '',
  handed_over_at: '2026-11-20T10:00:00+05:00', handed_over_by: 3, handed_over_by_name: 'Оспанов Бекзат',
  accrued_at: null, accrued_by: null, accrued_by_name: '', actual_amount: null, report_date: null,
  settlable: false, ...over,
});

const list = (items: PayrollItem[], over: Partial<PayrollList> = {}): PayrollList => ({
  items, total: items.length, truncated: false,
  totals: { count: items.length, accruals: '240000.00', deductions: '0.00', without_amount: 0, actual: null },
  months: [{ month: '2026-11-01', label: 'ноябрь 2026', handed: 2, accrued: 1,
    handed_amount: '240000.00', accrued_amount: '50000.00' }],
  can_edit: true, ...over,
});

const detail = (over: Partial<PayrollItemDetail> = {}): PayrollItemDetail => ({
  ...item(), events: [{ id: 1, kind: 'handed_over', kind_label: 'Передано в бухгалтерию',
    at: '2026-11-20T10:00:00+05:00', actor_id: 3, actor_name: 'Оспанов Бекзат', comment: '', data: {} }],
  can_edit: true, ...over,
});

const ROWS = [item(), item({ id: 2, source_id: 8, employee_name: 'Нуров Ербол', amount: '90000.00',
  title: 'Командировка в Алматы — Нуров Ербол', purpose: 'trip_advance', purpose_label: 'Командировка',
  reg_number: '№ 1-км от 20.11.2026', settlable: true })];

describe('PayrollPage', () => {
  beforeEach(() => {
    api.list.mockReset().mockResolvedValue(list(ROWS));
    api.one.mockReset().mockResolvedValue(detail());
    api.accrue.mockReset().mockResolvedValue({ items: ROWS });
    api.unaccrue.mockReset();
    api.settle.mockReset();
    api.download.mockReset().mockResolvedValue(undefined);
  });

  it('по умолчанию — что ждёт начисления; итог по всему отбору', async () => {
    renderWithProviders(<PayrollPage />, { route: '/payroll' });
    expect(await screen.findByText('Сейтов Айдар')).toBeInTheDocument();
    expect(api.list).toHaveBeenCalledWith({ status: 'handed' });
    expect(screen.getByText('Итого: 2')).toBeInTheDocument();
    expect(screen.getByText('240 000 ₸')).toBeInTheDocument();
    expect(screen.getByText('№ 1-п от 20.11.2026')).toBeInTheDocument();
  });

  it('удержание — со знаком минус и отдельной строкой итога', async () => {
    api.list.mockResolvedValue(list([item({
      id: 3, purpose: 'training_refund', purpose_label: 'Обучение: удержание при увольнении',
      direction: 'deduction', direction_label: 'Удержание', amount: '160438.36',
    })], { totals: { count: 1, accruals: '0.00', deductions: '160438.36', without_amount: 0, actual: null } }));
    renderWithProviders(<PayrollPage />, { route: '/payroll' });
    expect(await screen.findByText('−160 438,36 ₸')).toBeInTheDocument();
    expect(screen.getByText('удержания −160 438,36 ₸')).toBeInTheDocument();
    // Ноль начислений рядом с удержанием не показывается.
    expect(screen.queryByText('0 ₸')).not.toBeInTheDocument();
  });

  it('отметка «начислено» пачкой', async () => {
    const user = userEvent.setup();
    renderWithProviders(<PayrollPage />, { route: '/payroll' });
    await screen.findByText('Сейтов Айдар');
    await user.click(screen.getByRole('checkbox', { name: 'Выбрать все, что ждёт начисления' }));
    await user.click(screen.getByRole('button', { name: 'Отметить начисленными (2)' }));
    await waitFor(() => expect(api.accrue).toHaveBeenCalledWith([1, 2]));
  });

  it('месяц из сводки становится отбором; выгрузка — тем же отбором', async () => {
    const user = userEvent.setup();
    renderWithProviders(<PayrollPage />, { route: '/payroll' });
    const months = await screen.findByRole('list', { name: 'Месяцы начисления' });
    await user.click(within(months).getByText('ноябрь 2026'));
    await waitFor(() => expect(api.list).toHaveBeenLastCalledWith({ status: 'handed', month: '2026-11' }));
    await user.click(screen.getByRole('button', { name: /Выгрузить в Excel/ }));
    await waitFor(() => expect(api.download).toHaveBeenCalledWith(
      { status: 'handed', month: '2026-11' }, expect.stringMatching(/^Начисления — .*\.xlsx$/)));
  });

  it('снять отметку можно только с причиной', async () => {
    const user = userEvent.setup();
    api.list.mockResolvedValue(list([item({ status: 'accrued', accrued_at: '2026-11-21T10:00:00+05:00' })]));
    api.one.mockResolvedValue(detail({ status: 'accrued', accrued_at: '2026-11-21T10:00:00+05:00' }));
    api.unaccrue.mockResolvedValue(detail());
    renderWithProviders(<PayrollPage />, { route: '/payroll' });
    await user.click(await screen.findByText('Сейтов Айдар'));
    const dialog = await screen.findByRole('dialog');
    await user.click(await within(dialog).findByRole('button', { name: 'Снять отметку' }));
    const confirm = within(dialog).getAllByRole('button', { name: 'Снять отметку' }).at(-1)!;
    expect(confirm).toBeDisabled();
    await user.type(within(dialog).getByLabelText('Почему снимаете отметку'), 'Ошибка месяца');
    await user.click(confirm);
    await waitFor(() => expect(api.unaccrue).toHaveBeenCalledWith(1, 'Ошибка месяца'));
  });

  it('авансовый отчёт по командировке — после выплаты аванса', async () => {
    const user = userEvent.setup();
    api.one.mockResolvedValue(detail({ id: 2, purpose: 'trip_advance', settlable: true, status: 'accrued',
      accrued_at: '2026-11-21T10:00:00+05:00' }));
    api.settle.mockResolvedValue(detail({ id: 2, settlable: true, status: 'accrued', actual_amount: '85000.50',
      report_date: '2026-11-21' }));
    renderWithProviders(<PayrollPage />, { route: '/payroll' });
    await user.click(await screen.findByText('Нуров Ербол'));
    const dialog = await screen.findByRole('dialog');
    await user.type(await within(dialog).findByLabelText('Фактически израсходовано, ₸'), '85 000,50');
    expect(within(dialog).getByRole('button', { name: 'Сохранить' })).toBeDisabled();  // нет даты
  });

  it('у смотрящего (ФД) — без выбора и действий', async () => {
    const user = userEvent.setup();
    api.list.mockResolvedValue(list(ROWS, { can_edit: false }));
    api.one.mockResolvedValue(detail({ can_edit: false }));
    renderWithProviders(<PayrollPage />, { route: '/payroll' });
    await screen.findByText('Сейтов Айдар');
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
    await user.click(screen.getByText('Сейтов Айдар'));
    const dialog = await screen.findByRole('dialog');
    await within(dialog).findByText('Передано в бухгалтерию');
    expect(within(dialog).queryByRole('button', { name: 'Отметить начисленным' })).not.toBeInTheDocument();
  });
});
