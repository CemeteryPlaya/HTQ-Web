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

import type { AckPerson, HrDoc, HrDocAcks, HrDocList } from '@/api/hrDocs';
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
// Панель файлов — своя подсистема со своими тестами; здесь — какая папка.
vi.mock('@/components/files/FilesPanel', () => ({
  FilesPanel: ({ ownerType, ownerId, readOnly }: { ownerType: string; ownerId: number; readOnly?: boolean }) => (
    <div data-testid="files-panel">{`${ownerType}/${ownerId}${readOnly ? ' только чтение' : ''}`}</div>
  ),
}));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }));

const perms = vi.hoisted(() => ({ nodes: new Set<string>() }));
vi.mock('@/hooks/usePermissions', () => ({
  usePermissions: () => ({ can: (node: string) => perms.nodes.has(node) }),
}));

const api = vi.hoisted(() => ({
  list: vi.fn(), one: vi.fn(), create: vi.fn(), patch: vi.fn(), settings: vi.fn(),
  register: vi.fn(), annul: vi.fn(), download: vi.fn(), handOver: vi.fn(), withdraw: vi.fn(),
  applyPreview: vi.fn(), apply: vi.fn(),
  acks: vi.fn(), mark: vi.fn(), unmark: vi.fn(), remind: vi.fn(), print: vi.fn(), link: vi.fn(),
  acting: vi.fn(), assignActing: vi.fn(),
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
  fetchOrderApply: api.applyPreview,
  applyOrder: api.apply,
  fetchHrDocAcks: api.acks,
  markHrDocAck: api.mark,
  removeHrDocAck: api.unmark,
  remindHrDocAck: api.remind,
  openHrDocPdf: api.print,
  linkHireOrder: api.link,
  fetchAbsenceActing: api.acting,
  createActingAssignment: api.assignActing,
}));
vi.mock('@/api/hr', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/hr')>()),
  fetchEmployees: vi.fn(async () => [
    { id: 5, full_name: 'Сейтов Айдар', position_title: 'Кладовщик' },
  ]),
  // Сотрудник не из первой страницы списка — диалог догружает его по id.
  fetchEmployee: vi.fn(async (id: number) => ({ id, full_name: 'Ким Светлана', position_title: 'Бухгалтер' })),
  fetchPositions: vi.fn(async () => [{ id: 3, title: 'Бухгалтер' }]),
  fetchDepartments: vi.fn(async () => [{ id: 2, name: 'Финансы' }]),
  fetchWorkSites: vi.fn(async () => ({
    available: true, items: [{ id: 4, name: 'Аккудук', region: 'Кыргызстан', status: 'active' }],
  })),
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
    api.applyPreview.mockReset();
    api.apply.mockReset();
    api.acks.mockReset().mockResolvedValue(acks());
    api.mark.mockReset();
    api.unmark.mockReset();
    api.remind.mockReset();
    api.print.mockReset().mockResolvedValue(undefined);
    api.acting.mockReset().mockResolvedValue({ available: false, reason: 'not_absence' });
    api.assignActing.mockReset();
  });

  // Печать и ознакомление (24.11): PDF по кнопке; у изданного документа —
  // кто ознакомлен, отметки кадровика, срок взыскания и «Напомнить».
  const person = (over: Partial<AckPerson> = {}): AckPerson => ({
    employee_id: 5, name: 'Сейтов Айдар', has_account: true, electronic: null, hr_mark: null,
    acknowledged: false, overdue: false, ...over,
  });
  function acks(over: Partial<HrDocAcks> = {}): HrDocAcks {
    return {
      available: true, reason: null, persons: [person()], done: 0, total: 1,
      deadline: null, deadline_rule: null, needs_registration: false, can_mark: true, ...over,
    };
  }

  it('«Печать» открывает PDF документа', async () => {
    const user = userEvent.setup();
    renderAt('/hr/bonuses/7');
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: 'Печать' }));
    await waitFor(() => expect(api.print).toHaveBeenCalledWith('bonuses', 7));
  });

  it('черновик — блока ознакомления нет и запроса тоже', async () => {
    renderAt('/hr/bonuses/7');
    await screen.findByRole('dialog');
    expect(screen.queryByRole('region', { name: 'Ознакомление' })).not.toBeInTheDocument();
    expect(api.acks).not.toHaveBeenCalled();
  });

  it('утверждённый документ: кадровик отмечает отказ от подписи с актом', async () => {
    const user = userEvent.setup();
    api.one.mockResolvedValue(bonus({ approval_state: 'approved', editable: false }));
    const refused = { method: 'refused' as const, label: 'Отказ от подписи', on: '2026-11-25', note: 'Акт № 3' };
    api.mark.mockResolvedValue(acks({ persons: [person({ acknowledged: true, hr_mark: refused })], done: 1 }));
    renderAt('/hr/bonuses/7');

    const block = await screen.findByRole('region', { name: 'Ознакомление' });
    expect(await within(block).findByText('не ознакомлен(а)')).toBeInTheDocument();
    expect(within(block).getByText('0 из 1')).toBeInTheDocument();
    await user.click(within(block).getByRole('button', { name: 'Отметить' }));
    await user.selectOptions(within(block).getByLabelText('Как ознакомлен'), 'refused');
    await user.type(within(block).getByLabelText('Примечание'), 'Акт № 3');
    await user.click(within(block).getByRole('button', { name: 'Сохранить' }));
    await waitFor(() => expect(api.mark).toHaveBeenCalledWith('bonuses', 7, {
      employee_id: 5, method: 'refused', on: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/), note: 'Акт № 3',
    }));
    expect(await within(block).findByText('Отказ от подписи · 25.11.2026')).toBeInTheDocument();
    expect(within(block).getByText('1 из 1')).toBeInTheDocument();
  });

  it('взыскание: срок под роспись, просрочка и «Напомнить»', async () => {
    const user = userEvent.setup();
    const reprimand = bonus({
      id: 11, doc: 'reprimands', url: '/hr/reprimands/11', title: 'Замечание — Сейтов Айдар',
      subject_type: 'hr.reprimand', approval_state: 'approved', editable: false, journal: 'discipline',
      severity: 'remark', event_date: '2026-11-02', reason: 'Опоздание',
    });
    api.one.mockResolvedValue(reprimand);
    api.list.mockResolvedValue(list([]));
    const summary = acks({
      deadline: '2026-11-25', deadline_rule: 'ТК РК ст. 65 п. 5', persons: [person({ overdue: true })],
    });
    api.acks.mockResolvedValue(summary);
    api.remind.mockResolvedValue({ ...summary, reminded: 1, without_account: 0 });
    renderAt('/hr/reprimands/11');

    const block = await screen.findByRole('region', { name: 'Ознакомление' });
    expect(await within(block).findByText(/Под роспись — до 25\.11\.2026/)).toBeInTheDocument();
    expect(within(block).getByText('срок под роспись прошёл')).toBeInTheDocument();
    await user.click(within(block).getByRole('button', { name: 'Напомнить неознакомленным' }));
    await waitFor(() => expect(api.remind).toHaveBeenCalledWith('reprimands', 11));
  });

  it('в строке реестра — сколько ознакомлено', async () => {
    api.list.mockResolvedValue(list([bonus({ approval_state: 'approved', ack: { done: 0, total: 1 } })]));
    renderAt('/hr/bonuses');
    expect(await screen.findByText('ознакомлены: 0 из 1')).toBeInTheDocument();
  });

  // «Применить к карточке» (24.11): утверждённый приказ о переводе или
  // увольнении кадровик переносит в карточку сотрудника — сначала видно, что
  // изменится, потом кнопка; кнопку даёт сервер (`can_apply`).
  const dismissal = (over: Partial<HrDoc> = {}): HrDoc => ({
    id: 9, doc: 'orders', url: '/hr/orders/9', title: 'Приказ: увольнение — Сейтов Айдар',
    date: '2026-12-01', subject_type: 'hr.personnel_order', approval_state: 'approved', editable: false,
    created_at: '2026-11-20', registration: null, journal: 'personnel',
    employee_id: 5, employee_name: 'Сейтов Айдар', personnel_number: null,
    position_title: 'Кладовщик', department_name: 'Склад',
    kind: 'dismiss', kind_label: 'Увольнение', candidate_name: '', position_id: 3, department_id: 2,
    effective_date: '2026-12-01', salary: null, basis: 'Заявление', comment: '', site_id: null,
    applied_at: null,
    ...over,
  });
  const preview = (over = {}) => ({
    applicable: true, reason: null, applied_at: null,
    changes: [{ field: 'status', label: 'Статус', from: 'Работает', to: 'Уволен' }],
    contracts: [{ id: 1, label: 'Трудовой договор № 12 от 03.03.2025', terminated_at: '2026-12-01' }],
    warnings: [], basis: 'Приказ № 3-к от 20.11.2026', can_apply: true,
    ...over,
  });

  it('утверждённое увольнение: что изменится, затем «Применить к карточке»', async () => {
    const user = userEvent.setup();
    perms.nodes = new Set(['hr.orders']);
    api.list.mockResolvedValue(list([]));
    api.one.mockResolvedValue(dismissal());
    api.applyPreview.mockResolvedValue(preview());
    // Как сервер: после переноса и перечитанный приказ несёт `applied_at`.
    const applied = dismissal({ applied_at: '2026-11-25T10:00:00+05:00' });
    api.apply.mockImplementation(async () => {
      api.one.mockResolvedValue(applied);
      return applied;
    });
    renderAt('/hr/orders/9');

    const block = await screen.findByRole('region', { name: 'Карточка сотрудника' });
    expect(within(block).getByText(/Работает/)).toHaveTextContent('Статус: Работает → Уволен');
    expect(within(block).getByText('Трудовой договор № 12 от 03.03.2025 — прекращается 01.12.2026'))
      .toBeInTheDocument();
    expect(within(block).getByText('Основание прекращения: Приказ № 3-к от 20.11.2026')).toBeInTheDocument();

    await user.click(within(block).getByRole('button', { name: 'Применить к карточке' }));
    await waitFor(() => expect(api.apply).toHaveBeenCalledWith(9));
    expect(await within(screen.getByRole('region', { name: 'Карточка сотрудника' }))
      .findByText(/Перенесено в карточку 25\.11\.2026/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Открыть карточку' })).toHaveAttribute('href', '/hr/employees/5');
  });

  it('увольнение: когда закроется доступ и что передать до ухода (26.11)', async () => {
    perms.nodes = new Set(['hr.orders']);
    api.list.mockResolvedValue(list([]));
    api.one.mockResolvedValue(dismissal());
    api.applyPreview.mockResolvedValue(preview({
      access_closes_on: '2026-12-02',
      handover: ['Руководитель отдела «Склад» — назначьте нового руководителя в оргструктуре.',
        'Ждут его решения согласований: 2.'],
    }));
    renderAt('/hr/orders/9');

    const block = await screen.findByRole('region', { name: 'Карточка сотрудника' });
    expect(await within(block).findByText(/С 02\.12\.2026 права должности и вход в компанию/))
      .toBeInTheDocument();
    const handover = within(block).getByText('Что передать до увольнения').closest('[role="note"]');
    expect(handover).toHaveTextContent('Руководитель отдела «Склад»');
    expect(handover).toHaveTextContent('Ждут его решения согласований: 2.');
  });

  it('без права переводить и увольнять — объяснение вместо кнопки', async () => {
    perms.nodes = new Set(['hr.orders']);
    api.list.mockResolvedValue(list([]));
    api.one.mockResolvedValue(dismissal());
    api.applyPreview.mockResolvedValue(preview({ can_apply: false }));
    renderAt('/hr/orders/9');

    const block = await screen.findByRole('region', { name: 'Карточка сотрудника' });
    expect(await within(block).findByText(/вправе переводить и увольнять/)).toBeInTheDocument();
    expect(within(block).queryByRole('button', { name: 'Применить к карточке' })).not.toBeInTheDocument();
  });

  it('файлы документа — папка его владельца (подписанный экземпляр, приложения)', async () => {
    perms.nodes = new Set(['hr.orders']);
    api.list.mockResolvedValue(list([]));
    api.one.mockResolvedValue(dismissal({ files_owner: 'hr.personnel_order' }));
    api.applyPreview.mockResolvedValue(preview());
    renderAt('/hr/orders/9');
    expect(await screen.findByTestId('files-panel')).toHaveTextContent('hr.personnel_order/9');
  });

  it('черновик приказа — блока переноса нет', async () => {
    perms.nodes = new Set(['hr.orders']);
    api.list.mockResolvedValue(list([]));
    api.one.mockResolvedValue(dismissal({ approval_state: 'draft', editable: true }));
    renderAt('/hr/orders/9');
    await screen.findByRole('dialog');
    expect(screen.queryByRole('region', { name: 'Карточка сотрудника' })).not.toBeInTheDocument();
    expect(api.applyPreview).not.toHaveBeenCalled();
  });

  it('приказ о приёме кандидата: «Связать с карточкой» (25.11)', async () => {
    const user = userEvent.setup();
    perms.nodes = new Set(['hr.orders']);
    api.list.mockResolvedValue(list([]));
    const hire = dismissal({ id: 12, url: '/hr/orders/12', kind: 'hire', kind_label: 'Приём',
      employee_id: null, employee_name: null, candidate_name: 'Жаксылыков Нурлан' });
    api.one.mockResolvedValue(hire);
    api.link.mockResolvedValue({ ...hire, employee_id: 5, employee_name: 'Сейтов Айдар' });
    renderAt('/hr/orders/12');

    const block = await screen.findByRole('region', { name: 'Карточка сотрудника' });
    expect(within(block).getByText(/«Жаксылыков Нурлан» не связан с карточкой/)).toBeInTheDocument();
    await within(block).findByRole('option', { name: 'Сейтов Айдар — Кладовщик' });
    await user.selectOptions(within(block).getByLabelText('Сотрудник'), '5');
    await user.click(within(block).getByRole('button', { name: 'Связать с карточкой' }));
    await waitFor(() => expect(api.link).toHaveBeenCalledWith(12, 5));
  });

  it('приказ о переводе: объект — из справочника объектов', async () => {
    perms.nodes = new Set(['hr.orders']);
    api.list.mockResolvedValue(list([]));
    renderAt('/hr/orders?new=1&kind=transfer&employee_id=5&site_id=4');
    const dialog = await screen.findByRole('dialog');
    await within(dialog).findByRole('option', { name: 'Аккудук (Кыргызстан)' });
    expect(within(dialog).getByLabelText(/Объект/)).toHaveValue('4');
  });

  it('командировка на объект: объект из адреса, место — необязательно (25.11)', async () => {
    renderAt('/hr/business-trips?new=1&employee_id=5&site_id=4');
    const dialog = await screen.findByRole('dialog');
    await within(dialog).findByRole('option', { name: 'Аккудук (Кыргызстан)' });
    expect(within(dialog).getByLabelText(/Объект компании/)).toHaveValue('4');
    expect(within(dialog).getByLabelText(/Место командировки/)).not.toBeRequired();
    expect(within(dialog).queryByText(/Место командировки\s*\*/)).not.toBeInTheDocument();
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
    api.one.mockResolvedValue(bonus());
    const { unmount } = renderAt('/hr/bonuses/7');
    let dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('Номер присваивается после утверждения документа.')).toBeInTheDocument();
    expect(within(dialog).queryByRole('button', { name: 'Зарегистрировать' })).not.toBeInTheDocument();
    unmount();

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

  it('«Уволить» из реестра: вид, сотрудник, должность и отдел приходят из адреса', async () => {
    perms.nodes = new Set(['hr.orders']);
    renderAt('/hr/orders?new=1&kind=dismiss&employee_id=9&position_id=3&department_id=2&comment=x');
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByLabelText(/Вид приказа/)).toHaveValue('dismiss');
    // Сотрудника 9 нет в загруженном списке (там только 5) — он догружен по id.
    await within(dialog).findByRole('option', { name: 'Ким Светлана — Бухгалтер' });
    expect(within(dialog).getByLabelText(/Сотрудник/)).toHaveValue('9');
    await within(dialog).findByRole('option', { name: 'Финансы' });
    expect(within(dialog).getByLabelText(/Должность/)).toHaveValue('3');
    expect(within(dialog).getByLabelText(/Подразделение/)).toHaveValue('2');
    // Поле формы из адреса заполняется любое, а не только сотрудник.
    expect(within(dialog).getByLabelText(/Комментарий/)).toHaveValue('x');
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

  it('отпуск держателя должности из маршрутов — блок «Временный исполнитель» (26.11)', async () => {
    const user = userEvent.setup();
    perms.nodes = new Set(['hr.absences']);
    api.list.mockResolvedValue(list([]));
    api.one.mockResolvedValue({
      ...bonus(), id: 21, doc: 'leave-requests', url: '/hr/leave-requests/21',
      title: 'Отпуск — Сейтов Айдар', subject_type: 'hr.leave_request', approval_state: 'approved',
      editable: false, journal: 'leave', kind: 'annual', kind_label: 'Ежегодный',
      date_from: '2026-12-14', date_to: '2026-12-27', days: 14,
    } as unknown as HrDoc);
    api.acting.mockResolvedValue({
      available: true, reason: null, position: { id: 3, title: 'Финансовый директор' }, employee_id: 5,
      routes: [{ id: 1, name: 'Договор: ФД', subject_type: 'bpp.agreement', subject_label: 'Договор' }],
      is_manager: true, needed: true, period: { date_from: '2026-12-14', date_to: '2026-12-27' },
      acting: [], gaps: [{ date_from: '2026-12-14', date_to: '2026-12-27' }],
      basis: 'Приказ «О предоставлении отпуска»', can_assign: true,
    });
    renderAt('/hr/leave-requests/21');

    const block = await screen.findByRole('region', { name: 'Временный исполнитель' });
    expect(within(block).getByText(/Через неё идут согласования: Договор\./)).toBeInTheDocument();
    expect(within(block).getByRole('note')).toHaveTextContent('Не закрыто: 14.12.2026–27.12.2026');

    await user.click(within(block).getByRole('button', { name: 'Назначить временного исполнителя' }));
    // Форма уже с датами отсутствия и основанием из документа; сам
    // отсутствующий в выборе не предлагается.
    expect(within(block).getByDisplayValue('Приказ «О предоставлении отпуска»')).toBeInTheDocument();
    expect(within(block).getAllByDisplayValue(/14\.12\.2026|27\.12\.2026/)).toHaveLength(2);
    const who = within(block).getByLabelText('Кто исполняет');
    expect(within(who).queryByRole('option', { name: /Сейтов/ })).not.toBeInTheDocument();
    expect(within(block).getByRole('button', { name: 'Назначить' })).toBeDisabled();
  });
});
