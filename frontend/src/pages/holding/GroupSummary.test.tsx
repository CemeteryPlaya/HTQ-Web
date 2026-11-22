/**
 * Сводка группы (блок H, задача 5; H-08). Три ручки-читателя —
 * `hr/v1/holding/headcount`, `tasks/v1/holding/projects` и раздел БЗО
 * `bpp/v1/holding/summary` — каждая отвечает за свой блок.
 *
 * Проверяем то, что отличает этот экран от обычного списка:
 * - слияние двух независимых списков компаний по `company_slug`, а не по
 *   позиции — у ручек он может не совпадать;
 * - ошибка одной ручки НЕ закрывает экран: 403 от `tasks` у ФД (нет
 *   `tasks:admin`) прятал и численность, и раздел БЗО (H-08);
 * - нет права на блок — запроса нет вовсе;
 * - 403 — короткая строка «нет доступа к разделу», 503 и сбои — строка с
 *   кнопкой «Повторить»;
 * - `reports_last_date: null` — прочерк, а не сегодняшняя дата и не ноль;
 * - никаких заглушек «данные подключит второй разработчик».
 */
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { renderWithProviders } from '@/test/renderWithProviders';

import GroupSummary from './GroupSummary';

const headcount = vi.fn();
const projects = vi.fn();
const bppSummary = vi.fn();
vi.mock('@/api/holding', () => ({
  holdingApi: {
    headcount: () => headcount(),
    projects: () => projects(),
  },
}));
vi.mock('@/features/bpp/holding/api', () => ({
  bppHoldingApi: { summary: () => bppSummary() },
}));

const ORDER = ['none', 'read', 'write', 'admin'];
let levels: Record<string, string> = {};
let nodes: Record<string, string[]> = {};
vi.mock('@/hooks/usePermissions', () => ({
  usePermissions: () => ({
    atLeast: (m: string, req: string) => ORDER.indexOf(levels[m] ?? 'none') >= ORDER.indexOf(req),
    can: (node: string, flag: string) => (nodes[node] ?? []).includes(flag),
  }),
}));

vi.mock('@/components/Header', () => ({ Header: () => null }));
vi.mock('@/components/Footer', () => ({ Footer: () => null }));

const HEADCOUNT_OK = {
  companies: [{
    company_slug: 'hi-tech-group', company_name: 'Hi-Tech Group LTD',
    employees_active: 12, employees_total: 13, departments_active: 5,
    positions_active: 14, staffing_headcount: 14.0, staffing_payroll_fund: 7000000.0,
  }],
  totals: {
    employees_active: 12, employees_total: 13,
    staffing_headcount: 14.0, staffing_payroll_fund: 7000000.0,
  },
};

const PROJECTS_OK = {
  companies: [{
    company_slug: 'hi-tech-group', company_name: 'Hi-Tech Group LTD',
    projects_active: 3, sites_active: 2, tasks_open: 17, tasks_overdue: 4,
    reports_last_date: '2026-09-16',
  }],
  totals: { projects_active: 3, sites_active: 2, tasks_open: 17, tasks_overdue: 4 },
};

const BPP_OK = {
  companies: [{
    company_slug: 'hi-tech-group', company_name: 'Hi-Tech Group LTD', budgets: 2, budgets_other_currency: 0,
    limit_kzt: '1500000.00',
    invoices_to_pay: { count: 2, amount_kzt: '150.00' },
    invoices_paid: { count: 3, amount_kzt: '50.00' },
    agreements_active: 4,
  }],
  totals: {
    budgets: 2, limit_kzt: '1500000.00',
    invoices_to_pay: { count: 2, amount_kzt: '150.00' },
    invoices_paid: { count: 3, amount_kzt: '50.00' },
    agreements_active: 4,
  },
};

const FORBIDDEN = { response: { status: 403, data: { detail: 'Forbidden' } } };

// Форма реальной 5xx, а НЕ сырой axios-ответ: `api/client.ts` сворачивает
// любой ответ со status >= 500 в `Error` с `status` и `isServerError` — поля
// `response` у него нет (см. шапку `lib/apiError.ts`).
const serverError = (status: number, message: string) =>
  Object.assign(new Error(message), { status, isServerError: true });

describe('GroupSummary', () => {
  beforeEach(() => {
    headcount.mockReset();
    projects.mockReset();
    bppSummary.mockReset();
    // Кадровик холдинга с правом на работы — оба блока.
    levels = { hr: 'read', tasks: 'admin' };
    nodes = {};
  });

  it('рисует строку на компанию и строку «Итого по группе»', async () => {
    headcount.mockResolvedValue({ data: HEADCOUNT_OK });
    projects.mockResolvedValue({ data: PROJECTS_OK });
    renderWithProviders(<GroupSummary />);

    const table = await screen.findByTestId('holding-summary-table');
    expect(within(table).getByText('Hi-Tech Group LTD')).toBeInTheDocument();
    expect(within(table).getByText(/Итого по группе/)).toBeInTheDocument();
  });

  it('заглушек «второй разработчик» нет — ни бюджетов, ни согласований', async () => {
    headcount.mockResolvedValue({ data: HEADCOUNT_OK });
    projects.mockResolvedValue({ data: PROJECTS_OK });
    renderWithProviders(<GroupSummary />);

    await screen.findByTestId('holding-summary-table');
    expect(screen.queryByText(/второй разработчик/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/^0$/)).not.toBeInTheDocument();
  });

  it('компания без отчётов показывает прочерк, а не сегодняшнюю дату', async () => {
    headcount.mockResolvedValue({ data: HEADCOUNT_OK });
    projects.mockResolvedValue({
      data: {
        companies: [{ ...PROJECTS_OK.companies[0], reports_last_date: null }],
        totals: PROJECTS_OK.totals,
      },
    });
    renderWithProviders(<GroupSummary />);

    const table = await screen.findByTestId('holding-summary-table');
    const row = within(table).getByText('Hi-Tech Group LTD').closest('tr');
    expect(row).not.toBeNull();
    const today = new Date().toISOString().slice(0, 10);
    expect(row!.textContent).not.toContain(today);
    expect(within(row!).getByText('—')).toBeInTheDocument();
  });

  it('пока грузится — скелет, а не нули', () => {
    headcount.mockReturnValue(new Promise(() => {}));
    projects.mockReturnValue(new Promise(() => {}));
    renderWithProviders(<GroupSummary />);

    expect(screen.getByTestId('holding-summary-skeleton')).toBeInTheDocument();
    expect(screen.queryByTestId('holding-summary-table')).not.toBeInTheDocument();
    expect(screen.queryByText(/^0$/)).not.toBeInTheDocument();
  });

  it('H-08: ФД — 403 от работ не прячет ни численность, ни раздел БЗО', async () => {
    nodes = { 'bpp.holding': ['view'] };
    headcount.mockResolvedValue({ data: HEADCOUNT_OK });
    projects.mockRejectedValue(FORBIDDEN);
    bppSummary.mockResolvedValue({ data: BPP_OK });
    renderWithProviders(<GroupSummary />);

    const table = await screen.findByTestId('holding-summary-table');
    expect(within(table).getAllByText('12 / 13').length).toBeGreaterThan(0);
    // Колонок работ нет вовсе — не прочерки, будто у компаний нет проектов.
    expect(within(table).queryByText('Активные проекты')).not.toBeInTheDocument();
    // Короткая строка про недоступный раздел, по-человечески, без «Forbidden».
    const notice = screen.getByTestId('holding-tasks-forbidden');
    expect(notice).toHaveTextContent('Нет доступа к разделу «Работы по проектам».');
    expect(notice).not.toHaveTextContent('Forbidden');
    expect(await screen.findByTestId('bpp-holding-section')).toBeInTheDocument();
  });

  it('нет права на работы — запроса нет и строки об отказе тоже', async () => {
    levels = { hr: 'read', tasks: 'write' };
    headcount.mockResolvedValue({ data: HEADCOUNT_OK });
    renderWithProviders(<GroupSummary />);

    await screen.findByTestId('holding-summary-table');
    expect(projects).not.toHaveBeenCalled();
    expect(screen.queryByTestId('holding-tasks-forbidden')).not.toBeInTheDocument();
  });

  it('ФД без кадровых прав — только раздел БЗО, кадровую ручку не спрашиваем', async () => {
    levels = { bpp: 'read' };
    nodes = { 'bpp.holding': ['view'] };
    bppSummary.mockResolvedValue({ data: BPP_OK });
    renderWithProviders(<GroupSummary />);

    expect(await screen.findByTestId('bpp-holding-section')).toBeInTheDocument();
    expect(headcount).not.toHaveBeenCalled();
    expect(projects).not.toHaveBeenCalled();
    expect(screen.queryByTestId('holding-summary-table')).not.toBeInTheDocument();
  });

  it('403 с человеческим объяснением сервера показывает его рядом с названием раздела', async () => {
    headcount.mockRejectedValue({
      response: { status: 403, data: { detail: 'Сводка по группе доступна только на поддомене холдинга' } },
    });
    projects.mockResolvedValue({ data: PROJECTS_OK });
    renderWithProviders(<GroupSummary />);

    const notice = await screen.findByTestId('holding-hr-forbidden');
    expect(notice).toHaveTextContent('Нет доступа к разделу «Численность и штат».');
    expect(notice).toHaveTextContent(/только на поддомене холдинга/);
    // Работы при этом на месте.
    expect(screen.getByTestId('holding-summary-table')).toBeInTheDocument();
  });

  it('503 — «пересобираются» с кнопкой «Повторить», повтор перезапрашивает только свой блок', async () => {
    headcount
      .mockRejectedValueOnce(serverError(503, 'Сводные представления холдинга сейчас пересобираются'))
      .mockResolvedValueOnce({ data: HEADCOUNT_OK });
    projects.mockResolvedValue({ data: PROJECTS_OK });
    renderWithProviders(<GroupSummary />);

    const notice = await screen.findByTestId('holding-hr-unavailable');
    expect(notice).toHaveTextContent(/пересобираются/);
    expect(screen.queryByTestId('holding-hr-forbidden')).not.toBeInTheDocument();
    // Работы видны и во время пересборки численности.
    expect(within(screen.getByTestId('holding-summary-table')).queryByText('12 / 13')).not.toBeInTheDocument();

    await userEvent.click(within(notice).getByRole('button', { name: 'Повторить' }));

    await waitFor(() => expect(screen.queryByTestId('holding-hr-unavailable')).not.toBeInTheDocument());
    expect(within(screen.getByTestId('holding-summary-table')).getAllByText('12 / 13').length).toBeGreaterThan(0);
    expect(headcount).toHaveBeenCalledTimes(2);
    expect(projects).toHaveBeenCalledTimes(1);
  });

  it('прочий сбой — строка ошибки с «Повторить», а не пустая таблица', async () => {
    headcount.mockResolvedValue({ data: HEADCOUNT_OK });
    projects.mockRejectedValue(serverError(500, 'boom'));
    renderWithProviders(<GroupSummary />);

    const notice = await screen.findByTestId('holding-tasks-error');
    expect(notice).toHaveTextContent('Не удалось загрузить раздел «Работы по проектам».');
    expect(within(notice).getByRole('button', { name: 'Повторить' })).toBeInTheDocument();
    expect(screen.getByTestId('holding-summary-table')).toBeInTheDocument();
  });

  it('несовпадающие списки компаний: обе строки в таблице, «чужие» колонки — прочерк', async () => {
    headcount.mockResolvedValue({ data: HEADCOUNT_OK });
    projects.mockResolvedValue({
      data: {
        companies: [{
          company_slug: 'hi-tech-qazaqstan', company_name: 'Hi-Tech Qazaqstan',
          projects_active: 3, sites_active: 2, tasks_open: 17, tasks_overdue: 4,
          reports_last_date: '2026-09-16',
        }],
        totals: { projects_active: 3, sites_active: 2, tasks_open: 17, tasks_overdue: 4 },
      },
    });
    renderWithProviders(<GroupSummary />);

    const table = await screen.findByTestId('holding-summary-table');
    const hrOnlyRow = within(table).getByText('Hi-Tech Group LTD').closest('tr');
    const tasksOnlyRow = within(table).getByText('Hi-Tech Qazaqstan').closest('tr');
    expect(hrOnlyRow).not.toBeNull();
    expect(tasksOnlyRow).not.toBeNull();

    // Порядок колонок: компания, сотрудники, штат, ФОТ, проекты, объекты, задачи, просрочка, отчёт.
    const hrCells = hrOnlyRow!.querySelectorAll('td');
    const tasksCells = tasksOnlyRow!.querySelectorAll('td');

    expect(hrCells[1].textContent).toBe('12 / 13');
    expect(hrCells[4].textContent).toBe('—');
    expect(hrCells[6].textContent).toBe('—');
    expect(hrCells[7].textContent).toBe('—');
    expect(hrCells[8].textContent).toBe('—');

    expect(tasksCells[1].textContent).toBe('— / —');
    expect(tasksCells[2].textContent).toBe('—');
    expect(tasksCells[3].textContent).toBe('—');
    expect(tasksCells[4].textContent).toBe('3');
  });
});
