/**
 * Геометрия `ResourceGantt` (волна 3, спека §2.4 AC-1).
 *
 * Тест написан ДО переноса модели шкалы в общий каркас `TimelineGrid` и
 * закрепляет нынешние числа: положение и ширину отрезков (включая
 * `max(1, …)` и нижнюю границу 0.6), деления месяцев (в том числе на правом
 * краю шкалы), линию «сегодня» и ширину внутреннего блока. После переноса он
 * обязан остаться зелёным без правок — вид «Ресурсов» не меняется.
 */
import { render, screen } from '@testing-library/react';
import { format, parseISO } from 'date-fns';
import { ru } from 'date-fns/locale';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { AllocatedTask, ResourceRow } from '@/types/tasks';

import { ResourceGantt } from '../ResourceGantt';

vi.mock('@/components/ui/dual-scroll', () => ({
  TopScrollbar: () => <div data-testid="top-scrollbar" />,
}));

const task = (key: string, start: string, end: string | null): AllocatedTask => ({
  task_id: key, key, title: `Задача ${key}`, start_date: start, end_date: end,
  progress: 0, status: 'todo', allocation: 1,
});

// Таблица спеки AC-1: rangeFrom 2026-10-15, rangeTo 2026-12-01, totalDays = 47.
const CASES: { key: string; start: string; end: string | null; left: number; width: number }[] = [
  { key: 'G-1', start: '2026-11-05', end: '2026-11-10', left: (21 / 47) * 100, width: (5 / 47) * 100 },
  { key: 'G-2', start: '2026-10-10', end: '2026-10-20', left: 0, width: (5 / 47) * 100 },
  { key: 'G-3', start: '2026-10-01', end: '2026-10-10', left: 0, width: (1 / 47) * 100 },
  { key: 'G-4', start: '2026-11-05', end: '2026-11-05', left: (21 / 47) * 100, width: 0.6 },
  { key: 'G-5', start: '2026-11-25', end: '2026-12-20', left: (41 / 47) * 100, width: (6 / 47) * 100 },
  { key: 'G-6', start: '2026-11-05', end: null, left: (21 / 47) * 100, width: 0.6 },
];

const resource: ResourceRow = {
  resource_id: 'e-1', resource_kind: 'employee', resource_name: 'Иванов Иван', meta: {},
  allocated_tasks: CASES.map((c) => task(c.key, c.start, c.end)),
};

const close = (actual: string, expected: number) =>
  expect(Math.abs(parseFloat(actual) - expected)).toBeLessThan(1e-6);

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  vi.setSystemTime(new Date('2026-11-20T12:00:00'));
});

afterEach(() => {
  vi.useRealTimers();
});

describe('ResourceGantt — геометрия', () => {
  it('геометрия отрезков, делений и линии «сегодня» — как до переноса', () => {
    const { container } = render(
      <ResourceGantt resources={[resource]} rangeFrom="2026-10-15" rangeTo="2026-12-01" />,
    );

    for (const c of CASES) {
      const bar = screen.getByText(c.key).parentElement as HTMLElement;
      close(bar.style.left, c.left);
      close(bar.style.width, c.width);
      expect(bar.style.minWidth).toBe('8px');
    }

    const nov = format(parseISO('2026-11-01'), 'LLL yyyy', { locale: ru });
    const dec = format(parseISO('2026-12-01'), 'LLL yyyy', { locale: ru });
    const novTick = screen.getByText(nov);
    const decTick = screen.getByText(dec);
    close(novTick.style.left, (17 / 47) * 100);
    close(decTick.style.left, 100);
    // Ровно два деления в шапке.
    const header = novTick.parentElement as HTMLElement;
    expect(header.children).toHaveLength(2);

    const today = container.querySelector('.bg-red-500\\/60') as HTMLElement;
    expect(today).not.toBeNull();
    close(today.style.left, (36 / 47) * 100);

    const inner = container.querySelector('.overflow-x-auto > div') as HTMLElement;
    expect(inner.style.minWidth).toBe('804px');
  });
});
