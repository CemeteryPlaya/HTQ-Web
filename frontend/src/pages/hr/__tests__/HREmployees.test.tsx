/**
 * Реестр «Сотрудники» (доработка 24.11):
 *  - поиск, отбор и страницы — на сервере, «Всего» — `total` ответа, а не
 *    длина загруженной страницы (раньше экран брал первые 200 строк);
 *  - рядом со счётчиком нет технического уровня «ADMIN», только область, если
 *    она сужена;
 *  - поле поиска не принимается менеджером паролей за поле входа;
 *  - своей кнопки «Добавить сотрудника» у реестра нет — она на панели
 *    быстрых действий;
 *  - «Удалить» — только ошибочную карточку; отказ сервера показывается в
 *    диалоге вместе с переходом к приказу об увольнении.
 */
import React from 'react';
import { Route, Routes, useLocation } from 'react-router-dom';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { Employee } from '@/components/hr/employeeCommon';
import type { EmployeesPage } from '@/api/hr';
import { renderWithProviders } from '@/test/renderWithProviders';

vi.mock('@/components/hr/HRLayout', () => ({
  default: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));
vi.mock('@/components/hr/ShareEmployeeDialog', () => ({ ShareEmployeeDialog: () => null }));
vi.mock('@/components/hr/EmployeeBulkImportDialog', () => ({ default: () => null }));
vi.mock('@/components/hr/EmployeeFormDialog', () => ({
  EmployeeFormDialog: ({ open, employee }: { open: boolean; employee: Employee | null }) =>
    open ? <div data-testid="employee-form">{employee?.full_name ?? 'new'}</div> : null,
}));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const perms = vi.hoisted(() => ({
  nodes: new Set<string>(),
  scope: { kind: 'company' as 'company' | 'department' | 'site', id: null as number | null },
}));
vi.mock('@/hooks/usePermissions', () => ({
  usePermissions: () => ({
    isLoading: false,
    atLeast: () => true,
    level: () => 'admin',
    can: (node: string, flag: string) => perms.nodes.has(`${node}:${flag}`),
    scope: () => perms.scope,
  }),
}));

const hr = vi.hoisted(() => ({
  page: vi.fn(), one: vi.fn(), remove: vi.fn(), sites: vi.fn(),
}));
vi.mock('@/api/hr', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/hr')>()),
  fetchEmployeesPage: hr.page,
  fetchEmployee: hr.one,
  deleteEmployee: hr.remove,
  fetchWorkSites: hr.sites,
  fetchDepartments: vi.fn(async () => []),
  fetchPositions: vi.fn(async () => []),
}));

import HREmployees from '../HREmployees';

const kim: Employee = {
  id: 7, first_name: 'Светлана', last_name: 'Ким', middle_name: 'Юрьевна',
  full_name: 'Ким Светлана Юрьевна', email: 'kim.s@htq.kz', phone: '+7 (700) 100-20-02',
  position_id: 3, position: { id: 3, title: 'Главный бухгалтер' },
  department_id: 2, department: { id: 2, name: 'Финансы' },
  hire_date: '2024-08-08', status: 'active',
};

// Строки — в той форме, что реально отдаёт API (вложенные отдел и должность,
// как в `components/hr/employeeCommon`). `EmployeesPage` описывает их типом
// `@/types/hr`, где отдел и должность — числа; эти два типа в проекте
// расходятся, поэтому приведение — здесь, одно на все фикстуры.
const pageOf = (items: Employee[], over: Partial<EmployeesPage> = {}): EmployeesPage => ({
  items: items as unknown as EmployeesPage['items'], total: items.length, page: 1, pages: 1, limit: 50, ...over,
});

function LocationProbe() {
  const location = useLocation();
  return <div data-testid="location">{location.pathname + location.search}</div>;
}

function renderAt(route = '/hr/employees') {
  return renderWithProviders(
    <Routes>
      <Route path="/hr/employees" element={<HREmployees />} />
      <Route path="*" element={<LocationProbe />} />
    </Routes>,
    { route },
  );
}

describe('HREmployees', () => {
  beforeEach(() => {
    perms.nodes = new Set([
      'hr.employees:edit', 'hr.employees:create', 'hr.employees:delete', 'hr.orders:create',
    ]);
    perms.scope = { kind: 'company', id: null };
    hr.page.mockReset().mockResolvedValue(pageOf([kim], { total: 250, pages: 5 }));
    hr.one.mockReset().mockResolvedValue(kim);
    hr.remove.mockReset().mockResolvedValue(undefined);
    hr.sites.mockReset().mockResolvedValue({
      available: true, items: [{ id: 5, name: 'Аккудук', region: 'Кыргызстан', status: 'active' }],
    });
  });

  it('в командировке по утверждённому документу — подпись вместо «Активен» (24.11)', async () => {
    const away = {
      ...kim,
      absence: { kind: 'trip', leave_kind: null, label: 'В командировке до 12.12.2026 · Аккудук',
        date_from: '2026-11-20', date_to: '2026-12-12' },
    } as Employee;
    hr.page.mockResolvedValue(pageOf([away]));
    renderAt();
    expect(await screen.findByText('В командировке до 12.12.2026 · Аккудук')).toBeInTheDocument();
    expect(screen.queryByText('Активен')).not.toBeInTheDocument();
  });

  it('вкладки «Все / ЦО / Объекты» и объект из адреса уходят на сервер (25.11)', async () => {
    const user = userEvent.setup();
    hr.page.mockResolvedValue(pageOf([kim], {
      total: 9, placement_counts: { all: 9, office: 6, site: 3 },
    }));
    renderAt('/hr/employees?placement=site&site=5');
    const tabs = await screen.findByRole('group', { name: 'Где работают' });
    expect(within(tabs).getByRole('radio', { name: /Объекты\s*3/ })).toBeChecked();
    expect(within(tabs).getByRole('radio', { name: /ЦО\s*6/ })).toBeInTheDocument();
    expect(hr.page).toHaveBeenLastCalledWith(expect.objectContaining({ placement: 'site', site_id: 5 }));

    await user.click(within(tabs).getByRole('radio', { name: /ЦО/ }));
    await waitFor(() => expect(hr.page).toHaveBeenLastCalledWith(
      expect.objectContaining({ placement: 'office', site_id: undefined })));
    expect(screen.queryByRole('combobox', { name: 'Объект' })).not.toBeInTheDocument();
  });

  it('объект — рядом с отделом (24.11)', async () => {
    hr.page.mockResolvedValue(pageOf([{ ...kim, site_id: 5 }]));
    renderAt();
    expect(await screen.findByText('Финансы · Аккудук')).toBeInTheDocument();
  });

  it('счётчик — total сервера, без «ADMIN»; второй кнопки «Добавить сотрудника» нет', async () => {
    renderAt();
    expect(await screen.findByText('Ким С. Ю.')).toBeInTheDocument();
    expect(hr.page).toHaveBeenCalledWith({ page: 1, search: undefined, status: undefined, limit: 50 });
    expect(screen.getByTestId('employees-total')).toHaveTextContent('Всего: 250');
    expect(screen.queryByText(/ADMIN/i)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Добавить сотрудника/ })).not.toBeInTheDocument();
    expect(screen.getByText('Показано 1–50 из 250')).toBeInTheDocument();
  });

  it('суженная область — словами рядом со счётчиком', async () => {
    perms.scope = { kind: 'department', id: 2 };
    renderAt();
    await screen.findByText('Ким С. Ю.');
    expect(screen.getByTestId('employees-total')).toHaveTextContent('Всего: 250 · только ваш отдел');
  });

  it('поиск и статус уходят на сервер и начинают с первой страницы', async () => {
    const user = userEvent.setup();
    renderAt();
    await screen.findByText('Ким С. Ю.');

    await user.click(screen.getByRole('button', { name: 'Следующая страница' }));
    await waitFor(() => expect(hr.page).toHaveBeenLastCalledWith(expect.objectContaining({ page: 2 })));

    await user.type(screen.getByRole('searchbox'), 'бухгалтер');
    await waitFor(() => expect(hr.page).toHaveBeenLastCalledWith({
      page: 1, search: 'бухгалтер', status: undefined, limit: 50,
    }));
  });

  it('поле поиска — не поле входа для менеджеров паролей', async () => {
    renderAt();
    const input = await screen.findByRole('searchbox');
    expect(input).toHaveAttribute('autocomplete', 'off');
    expect(input).toHaveAttribute('data-lpignore', 'true');
    expect(input).toHaveAttribute('data-1p-ignore', 'true');
  });

  it('телефон — одной строкой', async () => {
    renderAt();
    const phone = await screen.findByText('+7 (700) 100-20-02');
    expect(phone).toHaveClass('whitespace-nowrap');
  });

  it('«Уволить» ведёт на приказ об увольнении с сотрудником, должностью и отделом', async () => {
    const user = userEvent.setup();
    renderAt();
    await screen.findByText('Ким С. Ю.');
    await user.click(screen.getByRole('button', { name: 'Ещё' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Уволить' }));
    expect(screen.getByTestId('location')).toHaveTextContent(
      '/hr/orders?new=1&kind=dismiss&employee_id=7&position_id=3&department_id=2',
    );
  });

  it('у уволенного и без права на приказы пункта «Уволить» нет', async () => {
    const user = userEvent.setup();
    hr.page.mockResolvedValue(pageOf([{ ...kim, status: 'terminated' }]));
    renderAt();
    await screen.findByText('Ким С. Ю.');
    await user.click(screen.getByRole('button', { name: 'Ещё' }));
    await screen.findByRole('menuitem', { name: 'Удалить ошибочную карточку' });
    expect(screen.queryByRole('menuitem', { name: 'Уволить' })).not.toBeInTheDocument();
  });

  it('удаление ошибочной карточки — через диалог', async () => {
    const user = userEvent.setup();
    renderAt();
    await screen.findByText('Ким С. Ю.');
    await user.click(screen.getByRole('button', { name: 'Ещё' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Удалить ошибочную карточку' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(dialog).toHaveTextContent('Карточка «Ким Светлана Юрьевна»');
    await user.click(within(dialog).getByRole('button', { name: 'Удалить' }));
    await waitFor(() => expect(hr.remove).toHaveBeenCalledWith(7));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
  });

  it('отказ «есть кадровые записи» — текстом в диалоге и переход к увольнению', async () => {
    const user = userEvent.setup();
    const detail = 'Карточку нельзя удалить: у сотрудника есть трудовой договор. '
      + 'Удалить можно только карточку, заведённую по ошибке; ушедшего сотрудника оформите приказом об увольнении.';
    hr.remove.mockRejectedValue({
      response: { status: 409, data: { detail, code: 'employee_has_records', records: ['трудовой договор'] } },
    });
    renderAt();
    await screen.findByText('Ким С. Ю.');
    await user.click(screen.getByRole('button', { name: 'Ещё' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Удалить ошибочную карточку' }));
    const dialog = await screen.findByRole('alertdialog');
    await user.click(within(dialog).getByRole('button', { name: 'Удалить' }));

    expect(await within(dialog).findByRole('alert')).toHaveTextContent(detail);
    expect(within(dialog).queryByRole('button', { name: 'Удалить' })).not.toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Оформить увольнение' }));
    expect(screen.getByTestId('location')).toHaveTextContent('/hr/orders?new=1&kind=dismiss&employee_id=7');
  });

  it('?edit=<id> открывает форму по id, даже если сотрудника нет на странице', async () => {
    hr.page.mockResolvedValue(pageOf([]));
    hr.one.mockResolvedValue({ ...kim, id: 301, full_name: 'Нурсеитов Даурен' });
    renderAt('/hr/employees?edit=301');
    expect(await screen.findByTestId('employee-form')).toHaveTextContent('Нурсеитов Даурен');
    expect(hr.one).toHaveBeenCalledWith(301);
  });
});
