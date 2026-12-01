/**
 * Карточка графика отпусков (волна 3, спека §2.4 п.4, п.7–9, AC-14…AC-18):
 * переключатель «Гант | Список», ширина карточки, добавление кликом по
 * диаграмме и запрос календаря только в виде «Гант».
 */
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { HrDoc, HrDocList, ScheduleLine } from '@/api/hrDocs';
import { CONFIG } from '@/features/hr/hrDocs/docConfig';
import { HrDocDialog } from '@/features/hr/hrDocs/HrDocDialog';
import { renderWithProviders } from '@/test/renderWithProviders';

vi.mock('@/components/ui/dual-scroll', () => ({
  TopScrollbar: () => <div data-testid="top-scrollbar" />,
}));
vi.mock('@/components/signoff/SubmitForApproval', () => ({ SubmitForApproval: () => null }));
vi.mock('@/components/signoff/SubjectProcesses', () => ({ SubjectProcesses: () => null }));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const api = vi.hoisted(() => ({ addLine: vi.fn(), calendar: vi.fn() }));
vi.mock('@/api/hrDocs', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/hrDocs')>()),
  addScheduleLine: api.addLine,
}));
vi.mock('@/api/calendar', () => ({ fetchProductionCalendar: api.calendar }));
vi.mock('@/api/hr', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/hr')>()),
  fetchEmployees: vi.fn(async () => [
    { id: 5, full_name: 'Сейтов Айдар', position_title: 'Кладовщик', status: 'active',
      department: 10, department_id: 10, department_name: 'Склад' },
    { id: 6, full_name: 'Уволенный Олег', position_title: 'Водитель', status: 'terminated',
      department: 10, department_id: 10, department_name: 'Склад' },
  ]),
  fetchPositions: vi.fn(async () => []),
  fetchDepartments: vi.fn(async () => []),
}));

const LINE: ScheduleLine = {
  id: 1, employee_id: 5, employee_name: 'Сейтов Айдар', position_title: 'Кладовщик',
  department_id: 10, department_name: 'Склад', date_from: '2026-03-02', date_to: '2026-03-15', days: 14,
};

const schedule = (over: Partial<HrDoc> = {}): HrDoc => ({
  id: 3, doc: 'vacation-schedules', url: '/hr/vacation-schedules/3', title: 'График отпусков на 2026 год',
  date: '2026-01-10', subject_type: 'hr.vacation_schedule', approval_state: 'draft', editable: true,
  created_at: '2026-01-10', registration: null, journal: 'leave',
  employee_id: null, employee_name: null, personnel_number: null, position_title: null, department_name: null,
  year: 2026, basis: '', comment: '', lines: [LINE],
  ...over,
});

const order = (): HrDoc => ({
  id: 9, doc: 'orders', url: '/hr/orders/9', title: 'Приказ о приёме', date: '2026-11-19',
  subject_type: 'hr.personnel_order', approval_state: 'draft', editable: true, created_at: '2026-11-19',
  registration: null, journal: 'personnel', employee_id: 5, employee_name: 'Сейтов Айдар',
  personnel_number: null, position_title: 'Кладовщик', department_name: 'Склад',
  kind: 'hire', effective_date: '2026-11-20', salary: null, basis: '', comment: '',
});

const flags = (over: Partial<HrDocList> = {}) => ({
  can_create: true, can_edit: true, can_delete: false, can_register: false, can_register_manual: false,
  sees_salary: false, edits_salary: false, ...over,
});

const open = (doc: HrDoc, key: 'vacation-schedules' | 'orders' = 'vacation-schedules', list = flags()) =>
  renderWithProviders(
    <HrDocDialog config={CONFIG[key]} open doc={doc} list={list} onClose={vi.fn()} onSaved={vi.fn()} />,
  );

const stubTrack = (el: HTMLElement, width: number) => {
  vi.spyOn(el, 'getBoundingClientRect').mockReturnValue(
    { left: 0, top: 0, width, height: 36, right: width, bottom: 36, x: 0, y: 0, toJSON: () => ({}) } as DOMRect,
  );
};

beforeEach(() => {
  api.addLine.mockReset();
  api.calendar.mockReset();
  api.calendar.mockResolvedValue([]);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('HrDocDialog — график отпусков', () => {
  it('по умолчанию «Гант», «Список» — прежний ul; ширина max-w-5xl, у приказа — max-w-2xl', async () => {
    const user = userEvent.setup();
    const view = open(schedule());
    const dialog = screen.getByRole('dialog');
    expect(dialog).toHaveClass('max-w-5xl');
    expect(dialog).not.toHaveClass('max-w-2xl');

    const gantt = screen.getByRole('button', { name: 'Гант' });
    const list = screen.getByRole('button', { name: 'Список' });
    expect(gantt).toHaveAttribute('aria-pressed', 'true');
    expect(list).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByRole('img', { name: /^Сейтов Айдар: 02\.03\.2026–15\.03\.2026, 14 дн\./ })).toBeInTheDocument();
    expect(screen.queryByRole('list')).toBeNull();

    await user.click(list);
    expect(list).toHaveAttribute('aria-pressed', 'true');
    const ul = screen.getByRole('list');
    expect(within(ul).getByText('Сейтов Айдар')).toBeInTheDocument();
    expect(ul).toHaveTextContent('02.03.2026–15.03.2026 (14 дн.)');
    expect(screen.queryByRole('img', { name: /^Сейтов Айдар:/ })).toBeNull();
    view.unmount();

    open(order(), 'orders');
    expect(screen.getByRole('dialog')).toHaveClass('max-w-2xl');
    expect(screen.getByRole('dialog')).not.toHaveClass('max-w-5xl');
  });

  it('клик заполняет строку добавления и фокус на «Добавить»; запрос только по кнопке', async () => {
    const user = userEvent.setup();
    api.addLine.mockResolvedValue(schedule());
    const view = open(schedule());
    // Строка действующего сотрудника появляется, когда пришёл список сотрудников.
    await waitFor(() => expect(view.baseElement.querySelector('[data-timeline-track="5"]')).not.toBeNull());
    const track = view.baseElement.querySelector('[data-timeline-track="5"]') as HTMLElement;
    stubTrack(track, 1825);
    fireEvent.click(track, { clientX: 912 });

    const add = screen.getByRole('button', { name: 'Добавить' });
    await waitFor(() => expect(add).toHaveFocus());
    expect(screen.getByRole('combobox', { name: 'Сотрудник' })).toHaveValue('5');
    expect(screen.getByRole('textbox', { name: 'С' })).toHaveValue('02.07.2026');
    expect(screen.getByRole('textbox', { name: 'По (включительно)' })).toHaveValue('15.07.2026');
    expect(api.addLine).not.toHaveBeenCalled();

    await user.click(add);
    expect(api.addLine).toHaveBeenCalledWith(3, { employee_id: 5, date_from: '2026-07-02', date_to: '2026-07-15' });
  });

  it('утверждённый график: строки добавления нет, клик ничего не заполняет', () => {
    const view = open(schedule({ editable: false, approval_state: 'approved' }));
    expect(screen.queryByRole('button', { name: 'Добавить' })).toBeNull();
    expect(screen.queryByRole('combobox', { name: 'Сотрудник' })).toBeNull();
    expect(view.baseElement.querySelector('[data-timeline-track]')).toBeNull();
    const track = screen.getByRole('img', { name: /^Сейтов Айдар:/ }).parentElement as HTMLElement;
    fireEvent.click(track, { clientX: 100 });
    expect(screen.queryByRole('button', { name: 'Добавить' })).toBeNull();
    expect(api.addLine).not.toHaveBeenCalled();
  });

  it('календарь грузится только в «Ганте», диапазон год-01-01…год-12-31', async () => {
    const user = userEvent.setup();
    const view = open(schedule());
    await waitFor(() => expect(api.calendar).toHaveBeenCalledTimes(1));
    expect(api.calendar).toHaveBeenCalledWith('2026-01-01', '2026-12-31');

    // В «Списке» у запроса нет наблюдателя: сброс кэша его не перезапрашивает.
    await user.click(screen.getByRole('button', { name: 'Список' }));
    await view.queryClient.invalidateQueries({ queryKey: ['production-calendar'] });
    expect(api.calendar).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole('button', { name: 'Гант' }));
    await waitFor(() => expect(api.calendar).toHaveBeenCalledTimes(2));
    expect(api.calendar).toHaveBeenLastCalledWith('2026-01-01', '2026-12-31');
  });

  it('выпадающий список — прежний options.employee', async () => {
    open(schedule());
    const select = screen.getByRole('combobox', { name: 'Сотрудник' });
    await waitFor(() => expect(within(select).getAllByRole('option')).toHaveLength(3));
    expect(within(select).getAllByRole('option').map((o) => o.textContent)).toEqual([
      '— выберите —', 'Сейтов Айдар — Кладовщик', 'Уволенный Олег — Водитель',
    ]);
  });
});
