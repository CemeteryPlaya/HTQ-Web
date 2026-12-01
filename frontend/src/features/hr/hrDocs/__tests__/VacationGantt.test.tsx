/**
 * График отпусков на диаграмме Ганта (волна 3, спека §2.4 п.3–7, AC-2…AC-13).
 *
 * `TopScrollbar` — заглушка (как `GanttScroll.test.tsx`), производственный
 * календарь — мок `@/api/calendar`, ширина дорожки в jsdom — подменой
 * `getBoundingClientRect`.
 */
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { format, parseISO } from 'date-fns';
import { enUS, ru } from 'date-fns/locale';
import i18n from 'i18next';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { ScheduleLine } from '@/api/hrDocs';
import { buildTimeline, spanPercent } from '@/components/gantt/TimelineGrid';
import { renderWithProviders } from '@/test/renderWithProviders';
import type { ProductionDay } from '@/types/calendar';
import type { Employee } from '@/types/hr';

import { HOLIDAY_CLASS, VacationGantt, WEEKEND_CLASS } from '../VacationGantt';

vi.mock('@/components/ui/dual-scroll', () => ({
  TopScrollbar: () => <div data-testid="top-scrollbar" />,
}));

const calendar = vi.hoisted(() => ({ fetch: vi.fn() }));
vi.mock('@/api/calendar', () => ({ fetchProductionCalendar: calendar.fetch }));

let nextId = 1;
const line = (over: Partial<ScheduleLine>): ScheduleLine => ({
  id: nextId++, employee_id: 1, employee_name: 'Иванов Иван', position_title: null,
  department_id: 10, department_name: 'Бухгалтерия',
  date_from: '2026-07-01', date_to: '2026-07-14', days: 14,
  ...over,
});

const emp = (over: Partial<Employee>): Employee => ({
  id: 100, full_name: 'Сотрудник', status: 'active', department: 10, department_id: 10,
  department_name: 'Бухгалтерия', position_title: null,
  ...over,
} as Employee);

const day = (date: string, day_type: ProductionDay['day_type']): ProductionDay =>
  ({ date, day_type, working_days_since_epoch: 0 });

const model2026 = buildTimeline('2026-01-01', '2027-01-01');

const close = (actual: string, expected: number, eps = 1e-6) =>
  expect(Math.abs(parseFloat(actual) - expected)).toBeLessThan(eps);

const render = (props: Partial<React.ComponentProps<typeof VacationGantt>> = {}) => {
  const onAddAt = vi.fn();
  const view = renderWithProviders(
    <VacationGantt year={2026} lines={[]} staff={[]} editable={false} onAddAt={onAddAt} {...props} />,
  );
  return { ...view, onAddAt };
};

const bar = (name: string | RegExp) => screen.getByRole('img', { name });

const stubTrack = (el: HTMLElement, width: number) => {
  vi.spyOn(el, 'getBoundingClientRect').mockReturnValue(
    { left: 0, top: 0, width, height: 36, right: width, bottom: 36, x: 0, y: 0, toJSON: () => ({}) } as DOMRect,
  );
};

beforeEach(() => {
  nextId = 1;
  calendar.fetch.mockReset();
  calendar.fetch.mockResolvedValue([]);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('VacationGantt', () => {
  it('12 подписей месяцев: янв … дек, без «янв. 2027»', () => {
    render({ lines: [line({})] });
    const header = screen.getByText('Сотрудник').nextElementSibling as HTMLElement;
    expect(header.children).toHaveLength(12);
    expect(header.children[0].textContent).toBe(format(new Date(2026, 0, 1), 'LLL', { locale: ru }));
    expect(header.children[11].textContent).toBe(format(new Date(2026, 11, 1), 'LLL', { locale: ru }));
    expect(screen.queryByText(format(new Date(2027, 0, 1), 'LLL yyyy', { locale: ru }))).toBeNull();
    expect(header.textContent).not.toMatch(/2027/);
  });

  it('подписи месяцев — на языке интерфейса', async () => {
    await i18n.changeLanguage('en');
    try {
      render({ lines: [line({})] });
      const header = screen.getByText('Сотрудник').nextElementSibling as HTMLElement;
      expect(header.children[0].textContent).toBe(format(new Date(2026, 0, 1), 'LLL', { locale: enUS }));
      expect(header.children[11].textContent).toBe('Dec');
    } finally {
      await i18n.changeLanguage('ru');
    }
  });

  it('отпуск 01.07–14.07: отрезок spanPercent(1 июля, 15 июля) и подпись', () => {
    render({ lines: [line({})] });
    const el = bar('Иванов Иван: 01.07.2026–14.07.2026, 14 дн.');
    const span = spanPercent(model2026, parseISO('2026-07-01'), parseISO('2026-07-15'));
    close(el.style.left, span.left);
    close(el.style.width, span.width);
    expect(el).toHaveAttribute('title', 'Иванов Иван: 01.07.2026–14.07.2026, 14 дн.');
  });

  it('отпуск через год обрезан по правому краю и «продолжается в 2027»', () => {
    render({ lines: [line({ date_from: '2026-12-25', date_to: '2027-01-10', days: 17 })] });
    const el = bar(/продолжается в 2027/);
    expect(Math.abs(parseFloat(el.style.left) + parseFloat(el.style.width) - 100)).toBeLessThan(0.01);
    expect(el.getAttribute('aria-label')).toContain('17 дн.');
    expect(el).toHaveAttribute('data-continues', 'true');
  });

  it('одноимённые отделы — две группы по department_id при любом порядке входа; «Без отдела» последней', () => {
    const lines = [
      line({ employee_id: 1, employee_name: 'Петров Пётр', department_id: 7, department_name: 'Склад' }),
      line({ employee_id: 2, employee_name: 'Сидоров Сидор', department_id: 3, department_name: 'Склад' }),
      line({ employee_id: 3, employee_name: 'Без Отдела', department_id: null, department_name: null }),
      line({ employee_id: 4, employee_name: 'Яковлев Яков', department_id: 9, department_name: 'Ясли' }),
    ];
    for (const input of [lines, [...lines].reverse()]) {
      const view = render({ lines: input });
      const headers = screen.getAllByText(/^(Склад|Ясли|Без отдела)$/).map((h) => h.textContent);
      expect(headers).toEqual(['Склад', 'Склад', 'Ясли', 'Без отдела']);
      const sid = screen.getByText('Сидоров Сидор');
      const pet = screen.getByText('Петров Пётр');
      // Склад #3 выше Склада #7.
      expect(sid.compareDocumentPosition(pet) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      view.unmount();
    }
  });

  it('общий день в отделе — пересечение у обоих; другой отдел и соседние дни — нет', () => {
    const first = render({
      lines: [
        line({ employee_id: 1, employee_name: 'Аманов А', date_from: '2026-07-01', date_to: '2026-07-14' }),
        line({ employee_id: 2, employee_name: 'Бекова Б', date_from: '2026-07-14', date_to: '2026-07-20', days: 7 }),
        line({ employee_id: 3, employee_name: 'Валиев В', department_id: 20, department_name: 'Склад',
          date_from: '2026-07-15', date_to: '2026-07-20', days: 6 }),
      ],
    });
    const a = bar(/^Аманов А:/);
    const b = bar(/^Бекова Б:/);
    expect(a).toHaveAttribute('data-overlap', 'true');
    expect(a).toHaveClass('ring-amber-500');
    expect(a.getAttribute('aria-label')).toContain('пересекается с: Бекова Б (14.07–20.07)');
    expect(b).toHaveAttribute('data-overlap', 'true');
    expect(b.getAttribute('aria-label')).toContain('пересекается с: Аманов А (01.07–14.07)');
    const c = bar(/^Валиев В:/);
    expect(c).not.toHaveAttribute('data-overlap');
    expect(c.getAttribute('aria-label')).not.toContain('пересекается');
    first.unmount();

    render({
      lines: [
        line({ employee_id: 1, employee_name: 'Аманов А', date_from: '2026-07-01', date_to: '2026-07-14' }),
        line({ employee_id: 4, employee_name: 'Гусев Г', date_from: '2026-07-15', date_to: '2026-07-28' }),
      ],
    });
    expect(bar(/^Аманов А:/)).not.toHaveAttribute('data-overlap');
    expect(bar(/^Гусев Г:/)).not.toHaveAttribute('data-overlap');
  });

  it('два отпуска одного сотрудника — одна строка; наложенные выделены', () => {
    render({
      lines: [
        line({ date_from: '2026-07-01', date_to: '2026-07-14' }),
        line({ date_from: '2026-07-10', date_to: '2026-07-20', days: 11 }),
      ],
    });
    expect(screen.getAllByText('Иванов Иван')).toHaveLength(1);
    const bars = screen.getAllByRole('img', { name: /^Иванов Иван:/ });
    expect(bars).toHaveLength(2);
    for (const el of bars) expect(el).toHaveAttribute('data-overlap', 'true');
  });

  it('пустые строки — только active и только при editable; terminated с отпуском — есть', () => {
    const staff = [
      emp({ id: 1, full_name: 'Иванов Иван' }),
      emp({ id: 2, full_name: 'Активный Без Отпуска' }),
      emp({ id: 3, full_name: 'Уволенный Без Отпуска', status: 'terminated' }),
      emp({ id: 4, full_name: 'Отстранённый Без Отпуска', status: 'suspended' }),
      emp({ id: 5, full_name: 'Уволенный С Отпуском', status: 'terminated' }),
    ];
    const lines = [line({ employee_id: 1 }), line({ employee_id: 5, employee_name: 'Уволенный С Отпуском' })];
    const view = render({ lines, staff, editable: false });
    expect(screen.getByText('Иванов Иван')).toBeInTheDocument();
    expect(screen.getByText('Уволенный С Отпуском')).toBeInTheDocument();
    expect(screen.queryByText('Активный Без Отпуска')).toBeNull();
    view.unmount();

    render({ lines, staff, editable: true });
    expect(screen.getByText('Иванов Иван')).toBeInTheDocument();
    expect(screen.getByText('Уволенный С Отпуском')).toBeInTheDocument();
    expect(screen.getByText('Активный Без Отпуска')).toBeInTheDocument();
    expect(screen.queryByText('Уволенный Без Отпуска')).toBeNull();
    expect(screen.queryByText('Отстранённый Без Отпуска')).toBeNull();
  });

  it('подложка: 2 элемента при 3 и 30 строках, класс праздника, pointer-events-none, слой раньше строк', async () => {
    calendar.fetch.mockResolvedValue([
      day('2026-07-03', 'working'), day('2026-07-04', 'weekend'), day('2026-07-05', 'weekend'),
      day('2026-07-06', 'holiday'), day('2026-07-07', 'short'),
    ]);
    for (const count of [3, 30]) {
      const lines = Array.from({ length: count }, (_, i) => line({ employee_id: i + 1, employee_name: `Сотрудник ${String(i).padStart(2, '0')}` }));
      const view = render({ lines });
      await waitFor(() => expect(view.container.querySelectorAll('[data-day-type]')).toHaveLength(2));
      const [weekend, holiday] = [...view.container.querySelectorAll<HTMLElement>('[data-day-type]')];
      expect(weekend).toHaveAttribute('data-day-type', 'weekend');
      expect(weekend).toHaveClass(WEEKEND_CLASS, 'pointer-events-none');
      expect(holiday).toHaveAttribute('data-day-type', 'holiday');
      expect(holiday).toHaveClass(HOLIDAY_CLASS, 'pointer-events-none');
      const firstRow = screen.getByText('Сотрудник 00');
      expect(weekend.compareDocumentPosition(firstRow) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      view.unmount();
    }
    expect(calendar.fetch).toHaveBeenCalledWith('2026-01-01', '2026-12-31');

    calendar.fetch.mockResolvedValue([
      day('2026-07-04', 'weekend'), day('2026-07-05', 'weekend'),
      day('2026-07-11', 'weekend'), day('2026-07-12', 'weekend'),
    ]);
    const view = render({ lines: [line({})] });
    await waitFor(() => expect(view.container.querySelectorAll('[data-day-type="weekend"]')).toHaveLength(2));
  });

  it('пустой календарь — сетка без подложки и без ошибки', async () => {
    const consoleError = vi.spyOn(console, 'error');
    const view = render({ lines: [line({})] });
    await waitFor(() => expect(calendar.fetch).toHaveBeenCalled());
    expect(view.container.querySelectorAll('[data-day-type]')).toHaveLength(0);
    expect(view.container.querySelector('[data-timeline-background]')).toBeNull();
    expect(screen.getByText('Сотрудник')).toBeInTheDocument();
    expect(consoleError).not.toHaveBeenCalled();
  });

  it('клик по пустому месту: x=912 из 1825 → 2026-07-02…2026-07-15; 30.12 → to 2026-12-31', () => {
    const { container, onAddAt } = render({ lines: [line({ employee_id: 1 })], editable: true });
    const track = container.querySelector('[data-timeline-track="1"]') as HTMLElement;
    stubTrack(track, 1825);
    fireEvent.click(track, { clientX: 912 });
    expect(onAddAt).toHaveBeenLastCalledWith(1, '2026-07-02', '2026-07-15');
    fireEvent.click(track, { clientX: 363 * 5 + 2 });
    expect(onAddAt).toHaveBeenLastCalledWith(1, '2026-12-30', '2026-12-31');
  });

  it('клик по отрезку и при editable=false — onAddAt не вызван', () => {
    const editable = render({ lines: [line({ employee_id: 1 })], editable: true });
    const el = bar(/^Иванов Иван:/);
    stubTrack(el.parentElement as HTMLElement, 1825);
    fireEvent.click(el, { clientX: 900 });
    expect(editable.onAddAt).not.toHaveBeenCalled();
    editable.unmount();

    const readOnly = render({ lines: [line({ employee_id: 1 })], editable: false });
    expect(readOnly.container.querySelector('[data-timeline-track]')).toBeNull();
    const track = bar(/^Иванов Иван:/).parentElement as HTMLElement;
    expect(track).not.toHaveClass('cursor-cell');
    stubTrack(track, 1825);
    fireEvent.click(track, { clientX: 100 });
    expect(readOnly.onAddAt).not.toHaveBeenCalled();
  });

  it('порядок хуков «пусто → данные»', () => {
    const consoleError = vi.spyOn(console, 'error');
    const onAddAt = vi.fn();
    const view = renderWithProviders(
      <VacationGantt year={2026} lines={[]} staff={[]} editable={false} onAddAt={onAddAt} />,
    );
    expect(screen.getByText(/Строк пока нет/)).toBeInTheDocument();
    view.rerender(<VacationGantt year={2026} lines={[line({})]} staff={[]} editable={false} onAddAt={onAddAt} />);
    expect(screen.getByTestId('top-scrollbar')).toBeInTheDocument();
    view.rerender(<VacationGantt year={2026} lines={[]} staff={[]} editable={false} onAddAt={onAddAt} />);
    expect(screen.getByText(/Строк пока нет/)).toBeInTheDocument();
    expect(consoleError).not.toHaveBeenCalled();
  });
});
