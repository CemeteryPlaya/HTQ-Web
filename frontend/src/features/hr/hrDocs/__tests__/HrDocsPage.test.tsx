/**
 * «Кадровые документы»: вкладки по правам, создание из формы (обязательные
 * поля проверяются до отправки), карточка по адресу `/hr/<тип>/<id>` и
 * замок согласования — у документа на согласовании форма только для чтения.
 */
import React from 'react';
import { Route, Routes } from 'react-router-dom';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { HrDoc, HrDocList } from '@/api/hrDocs';
import HrDocsPage from '@/features/hr/hrDocs/HrDocsPage';
import { renderWithProviders } from '@/test/renderWithProviders';

vi.mock('@/components/hr/HRLayout', () => ({
  default: ({ title, children }: { title: string; children: React.ReactNode }) => (
    <div><h1>{title}</h1>{children}</div>
  ),
}));
// Отправка и ход согласования — свои компоненты со своими тестами.
vi.mock('@/components/signoff/SubmitForApproval', () => ({
  SubmitForApproval: ({ state }: { state: string }) => <div data-testid="submit">{state}</div>,
}));
vi.mock('@/components/signoff/SubjectProcesses', () => ({ SubjectProcesses: () => null }));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const perms = vi.hoisted(() => ({ nodes: new Set<string>() }));
vi.mock('@/hooks/usePermissions', () => ({
  usePermissions: () => ({ can: (node: string) => perms.nodes.has(node) }),
}));

const api = vi.hoisted(() => ({
  list: vi.fn(), one: vi.fn(), create: vi.fn(), patch: vi.fn(), settings: vi.fn(),
  register: vi.fn(), annul: vi.fn(), download: vi.fn(), handOver: vi.fn(), withdraw: vi.fn(),
}));
vi.mock('@/api/hrDocs', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/hrDocs')>()),
  fetchHrDocs: api.list,
  fetchHrDoc: api.one,
  createHrDoc: api.create,
  patchHrDoc: api.patch,
  fetchHrDocsSettings: api.settings,
  registerHrDoc: api.register,
  annulHrDocRegistration: api.annul,
  downloadHrDocs: api.download,
  handOverHrDoc: api.handOver,
  withdrawHrDocPayroll: api.withdraw,
}));
vi.mock('@/api/hr', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/hr')>()),
  fetchEmployees: vi.fn(async () => [
    { id: 5, full_name: 'Сейтов Айдар', position_title: 'Кладовщик' },
  ]),
  fetchPositions: vi.fn(async () => []),
  fetchDepartments: vi.fn(async () => []),
}));

const bonus = (over: Partial<HrDoc> = {}): HrDoc => ({
  id: 7, doc: 'bonuses', url: '/hr/bonuses/7', title: 'Премия (по kpi) — Сейтов Айдар',
  date: '2026-11-19', subject_type: 'hr.bonus', approval_state: 'draft', editable: true,
  created_at: '2026-11-19', registration: null, journal: 'incentive',
  employee_id: 5, employee_name: 'Сейтов Айдар', personnel_number: null,
  position_title: 'Кладовщик', department_name: 'Склад',
  kind: 'kpi', kind_label: 'По KPI', amount: '150000.00', period: '2026-Q3', basis: '', comment: '',
  ...over,
});

const REG = {
  id: 1, journal: 'incentive' as const, journal_title: 'Поощрения', number: '3-п',
  reg_date: '2026-11-20', label: '№ 3-п от 20.11.2026', manual: false,
};

const list = (items: HrDoc[], over: Partial<HrDocList> = {}): HrDocList => ({
  items, total: items.length, truncated: false,
  counts: { all: items.length, draft: items.length, pending: 0, approved: 0, rejected: 0 },
  totals: { count: items.length, amount: '150000.00' },
  can_create: true, can_edit: true, can_delete: true, can_register: true, can_register_manual: false,
  sees_salary: true, edits_salary: true, ...over,
});

function renderAt(route: string) {
  return renderWithProviders(
    <Routes>
      <Route path="/hr/:doc" element={<HrDocsPage />} />
      <Route path="/hr/:doc/:id" element={<HrDocsPage />} />
    </Routes>,
    { route },
  );
}

describe('HrDocsPage', () => {
  beforeEach(() => {
    perms.nodes = new Set(['hr.incentives', 'hr.absences']);
    api.list.mockReset().mockResolvedValue(list([bonus()]));
    api.one.mockReset().mockResolvedValue(bonus());
    api.create.mockReset().mockResolvedValue(bonus({ id: 8, url: '/hr/bonuses/8' }));
    api.patch.mockReset();
    api.settings.mockReset().mockResolvedValue({ journals: [], can_edit: false, can_view_journals: true });
    api.register.mockReset();
    api.annul.mockReset();
    api.download.mockReset().mockResolvedValue(undefined);
    api.handOver.mockReset();
    api.withdraw.mockReset();
  });

  it('вкладки — по правам; без права на приказы экран уводит на разрешённую', async () => {
    renderAt('/hr/orders');
    const tabs = await screen.findByRole('navigation', { name: 'Виды документов' });
    expect(within(tabs).queryByText('Приказы')).not.toBeInTheDocument();
    expect(within(tabs).getByText('Премии')).toHaveAttribute('aria-current', 'page');
    expect(within(tabs).getByText('Отпуска')).toBeInTheDocument();
    expect(await screen.findByText('По KPI · 2026-Q3')).toBeInTheDocument();
  });

  it('сумма — своей колонкой, итог — по всему отбору, даже когда строк больше показанных', async () => {
    api.list.mockResolvedValue(list([bonus()], {
      total: 812, truncated: true, totals: { count: 812, amount: '98500000.00' },
    }));
    renderAt('/hr/bonuses');
    expect(await screen.findByText('Итого: 812')).toBeInTheDocument();
    expect(screen.getByText('98 500 000 ₸')).toBeInTheDocument();
    expect(screen.getByText('150 000 ₸')).toBeInTheDocument();
    expect(screen.getByText(/Показаны 1 из 812/)).toBeInTheDocument();
  });

  it('отбор и поиск уходят на сервер, счётчики вкладок — из ответа', async () => {
    const user = userEvent.setup();
    api.list.mockResolvedValue(list([bonus()], {
      counts: { all: 9, draft: 2, pending: 3, approved: 4, rejected: 0 },
    }));
    renderAt('/hr/bonuses');
    const approved = await screen.findByRole('radio', { name: /Утверждено\s*4/ });
    await user.click(approved);
    await waitFor(() => expect(api.list).toHaveBeenLastCalledWith('bonuses', { state: 'approved' }));

    await user.selectOptions(screen.getByLabelText('Регистрация'), 'no');
    await waitFor(() => expect(api.list).toHaveBeenLastCalledWith('bonuses',
      { state: 'approved', registered: 'no' }));

    await user.type(screen.getByLabelText(/Поиск по сотруднику/), 'Сейтов');
    await waitFor(() => expect(api.list).toHaveBeenLastCalledWith('bonuses',
      { state: 'approved', registered: 'no', q: 'Сейтов' }));
  });

  it('«Выгрузить в Excel» — тем же отбором', async () => {
    const user = userEvent.setup();
    renderAt('/hr/bonuses');
    await user.click(await screen.findByRole('button', { name: /Выгрузить в Excel/ }));
    await waitFor(() => expect(api.download).toHaveBeenCalledWith(
      'bonuses', {}, expect.stringMatching(/^Премии — .*\.xlsx$/)));
  });

  it('утверждённую премию регистрируют кнопкой; номер виден в реестре и карточке', async () => {
    const user = userEvent.setup();
    api.one.mockResolvedValue(bonus({ approval_state: 'approved', editable: false }));
    api.register.mockResolvedValue(bonus({ approval_state: 'approved', editable: false, registration: REG }));
    renderAt('/hr/bonuses/7');
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: 'Зарегистрировать' }));
    await waitFor(() => expect(api.register).toHaveBeenCalledWith('bonuses', 7, {}));
    // Ручного номера у кадровика без права руководителя нет.
    expect(within(dialog).queryByRole('button', { name: /вручную/ })).not.toBeInTheDocument();
  });

  it('черновик не регистрируют — подсказка; зарегистрированный закрыт для правки', async () => {
    // Номер и бухгалтерия до утверждения — одной строкой, без двух разделов.
    api.one.mockResolvedValue(bonus({ payroll_available: true }));
    const { unmount } = renderAt('/hr/bonuses/7');
    let dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('Номер и передача в бухгалтерию — после утверждения.')).toBeInTheDocument();
    expect(within(dialog).queryByRole('region', { name: 'Регистрация' })).not.toBeInTheDocument();
    expect(within(dialog).queryByRole('region', { name: 'Бухгалтерия' })).not.toBeInTheDocument();
    expect(within(dialog).queryByRole('button', { name: 'Зарегистрировать' })).not.toBeInTheDocument();
    unmount();

    // Без «Начислений» — только подсказка регистрации.
    api.one.mockResolvedValue(bonus());
    const second = renderAt('/hr/bonuses/7');
    dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('Номер присваивается после утверждения документа.')).toBeInTheDocument();
    second.unmount();

    api.one.mockResolvedValue(bonus({ approval_state: 'approved', editable: false, registration: REG }));
    api.list.mockResolvedValue(list([bonus({ registration: REG })], { can_register_manual: true }));
    renderAt('/hr/bonuses/7');
    dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText(/Документ зарегистрирован \(№ 3-п от 20\.11\.2026\)/)).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Аннулировать регистрацию' })).toBeInTheDocument();
  });

  it('аннулирование — с причиной', async () => {
    const user = userEvent.setup();
    api.one.mockResolvedValue(bonus({ approval_state: 'approved', editable: false, registration: REG }));
    api.list.mockResolvedValue(list([bonus({ registration: REG })], { can_register_manual: true }));
    api.annul.mockResolvedValue(bonus({ approval_state: 'approved', editable: false }));
    renderAt('/hr/bonuses/7');
    const dialog = await screen.findByRole('dialog');
    await user.click(await within(dialog).findByRole('button', { name: 'Аннулировать регистрацию' }));
    const confirm = within(dialog).getByRole('button', { name: 'Аннулировать' });
    expect(confirm).toBeDisabled();
    await user.type(within(dialog).getByLabelText(/Причина/), 'Ошибка в дате');
    await user.click(confirm);
    await waitFor(() => expect(api.annul).toHaveBeenCalledWith('bonuses', 7, 'Ошибка в дате'));
  });

  it('новая премия: обязательные поля до отправки, затем тело запроса', async () => {
    const user = userEvent.setup();
    renderAt('/hr/bonuses');
    await user.click(await screen.findByRole('button', { name: 'Новая премия' }));
    const dialog = await screen.findByRole('dialog');

    await user.click(within(dialog).getByRole('button', { name: 'Сохранить' }));
    expect(within(dialog).getByRole('alert')).toHaveTextContent('Заполните: Сотрудник, Сумма, ₸');
    expect(api.create).not.toHaveBeenCalled();

    await within(dialog).findByRole('option', { name: 'Сейтов Айдар — Кладовщик' });
    await user.selectOptions(within(dialog).getByLabelText(/Сотрудник/), '5');
    await user.type(within(dialog).getByLabelText(/Сумма/), '150 000,50');
    await user.click(within(dialog).getByRole('button', { name: 'Сохранить' }));
    await waitFor(() => expect(api.create).toHaveBeenCalledWith('bonuses', {
      employee_id: 5, kind: 'one_time', amount: '150000.50',
    }));
  });

  it('карточка по адресу; на согласовании — только чтение', async () => {
    api.one.mockResolvedValue(bonus({ approval_state: 'pending', editable: false }));
    renderAt('/hr/bonuses/7');
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText(/правка закрыта/)).toBeInTheDocument();
    expect(within(dialog).getByLabelText(/Сумма/)).toBeDisabled();
    expect(within(dialog).queryByRole('button', { name: 'Сохранить' })).not.toBeInTheDocument();
    expect(within(dialog).queryByRole('button', { name: 'Удалить' })).not.toBeInTheDocument();
    expect(within(dialog).getByTestId('submit')).toHaveTextContent('pending');
  });

  it('правка шлёт только изменённое', async () => {
    api.patch.mockResolvedValue(bonus({ basis: 'Положение п. 3' }));
    const user = userEvent.setup();
    renderAt('/hr/bonuses/7');
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByLabelText(/Основание/), 'Положение п. 3');
    await user.click(within(dialog).getByRole('button', { name: 'Сохранить' }));
    await waitFor(() => expect(api.patch).toHaveBeenCalledWith('bonuses', 7, { basis: 'Положение п. 3' }));
  });

  it('зарегистрированную премию передают в бухгалтерию за месяц и отзывают', async () => {
    const user = userEvent.setup();
    const PAYROLL = {
      item_id: 3, status: 'handed' as const, month: '2026-11-01', month_label: 'ноябрь 2026',
      amount: '150000.00', accrued_at: null, actual_amount: null,
    };
    const approved = { approval_state: 'approved' as const, editable: false, registration: REG, payroll_available: true };
    // После передачи карточка перечитывается — сервер отдаёт уже переданную.
    api.one.mockResolvedValueOnce(bonus({ ...approved, payroll: null }))
      .mockResolvedValue(bonus({ ...approved, payroll: PAYROLL }));
    api.handOver.mockResolvedValue(bonus({ ...approved, payroll: PAYROLL }));
    api.withdraw.mockResolvedValue(bonus({ ...approved, payroll: null }));
    renderAt('/hr/bonuses/7');
    const dialog = await screen.findByRole('dialog');
    const section = within(dialog).getByRole('region', { name: 'Бухгалтерия' });
    // Месяц начисления по умолчанию — текущий.
    const now = new Date();
    const current = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
    expect(within(section).getByLabelText('Месяц начисления')).toHaveValue(current);
    await user.click(within(section).getByRole('button', { name: 'Передать в бухгалтерию' }));
    await waitFor(() => expect(api.handOver).toHaveBeenCalledWith('bonuses', 7, current));
    expect(await within(section).findByText('месяц начисления: ноябрь 2026')).toBeInTheDocument();
    await user.click(within(section).getByRole('button', { name: 'Отозвать' }));
    await waitFor(() => expect(api.withdraw).toHaveBeenCalledWith('bonuses', 7));
  });

  it('незарегистрированную — не передают: подсказка вместо кнопки', async () => {
    api.one.mockResolvedValue(bonus({
      approval_state: 'approved', editable: false, payroll: null, payroll_available: true,
    }));
    renderAt('/hr/bonuses/7');
    const dialog = await screen.findByRole('dialog');
    const section = within(dialog).getByRole('region', { name: 'Бухгалтерия' });
    expect(within(section).getByText(/Сначала зарегистрируйте документ/)).toBeInTheDocument();
    expect(within(section).queryByRole('button', { name: 'Передать в бухгалтерию' })).not.toBeInTheDocument();
  });

  it('отбор «Бухгалтерия» и статус в строке — только когда «Начисления» включены', async () => {
    const user = userEvent.setup();
    const handed = { item_id: 3, status: 'handed' as const, month: '2026-11-01', month_label: 'ноябрь 2026',
      amount: '150000.00', accrued_at: null, actual_amount: null };
    api.list.mockResolvedValue(list([bonus({ payroll: handed })], { payroll_available: true }));
    renderAt('/hr/bonuses');
    expect(await screen.findByText('бухгалтерия: ждёт начисления · ноябрь 2026')).toBeInTheDocument();
    await user.selectOptions(screen.getByLabelText('Бухгалтерия'), 'handed');
    await waitFor(() => expect(api.list).toHaveBeenLastCalledWith('bonuses', { payroll: 'handed' }));
  });

  it('без «Начислений» отбора «Бухгалтерия» нет', async () => {
    api.list.mockResolvedValue(list([bonus()], { payroll_available: false }));
    renderAt('/hr/bonuses');
    await screen.findByText('По KPI · 2026-Q3');
    expect(screen.queryByLabelText('Бухгалтерия')).not.toBeInTheDocument();
  });

  it('без права на кадровые документы — объяснение', async () => {
    perms.nodes = new Set();
    renderAt('/hr/orders');
    expect(await screen.findByText('Нет доступа к кадровым документам.')).toBeInTheDocument();
  });
});
