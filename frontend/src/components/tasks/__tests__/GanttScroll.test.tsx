/**
 * Ганты и верхняя полоса прокрутки (ревью 30.11, п.8; спека волны 1 §2.4 AC-10).
 *
 * `TopScrollbar` — заглушка: всегда рисуется и запоминает `target` (в jsdom
 * переполнения нет, и настоящая полоса вернула бы `null`). Вторая проверка —
 * порядок хуков: callback-ref Ганта стоит ДО раннего `return` пустого
 * состояния, иначе «пусто → данные» уронило бы React
 * («Rendered more hooks than during the previous render»).
 */
import { render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { ResourceRow, Task } from '@/types/tasks';

import { GanttChart } from '../GanttChart';
import { ResourceGantt } from '../ResourceGantt';

const scrollbar = vi.hoisted(() => ({ target: null as HTMLElement | null }));

vi.mock('@/components/ui/dual-scroll', () => ({
  TopScrollbar: ({ target }: { target: HTMLElement | null }) => {
    scrollbar.target = target;
    return <div data-testid="top-scrollbar" />;
  },
}));

const task = {
  id: 1, key: 'T-1', summary: 'Монтаж', status: 'in_progress',
  start_date: '2026-11-01', due_date: '2026-11-20', created_at: '2026-10-30T00:00:00Z',
  completed_at: null, effective_start_date: null, effective_due_date: null,
} as unknown as Task;

const resource: ResourceRow = {
  resource_id: 'e-1', resource_kind: 'employee', resource_name: 'Иванов', meta: {},
  allocated_tasks: [],
};

const expectBarAboveScroller = () => {
  const target = scrollbar.target;
  expect(target).not.toBeNull();
  expect(target).toHaveClass('overflow-x-auto', 'rounded-lg', 'border');
  const bar = screen.getByTestId('top-scrollbar');
  expect(target!.previousElementSibling).toBe(bar);
  expect(bar.contains(target)).toBe(false);
};

afterEach(() => {
  scrollbar.target = null;
  vi.restoreAllMocks();
});

describe('Ганты и верхняя полоса прокрутки', () => {
  it('GanttChart: полоса над контейнером прокрутки', () => {
    render(<GanttChart tasks={[task]} />);
    expectBarAboveScroller();
  });

  it('ResourceGantt: полоса над контейнером прокрутки', () => {
    render(<ResourceGantt resources={[resource]} rangeFrom="2026-11-01" rangeTo="2026-11-30" />);
    expectBarAboveScroller();
  });

  it('порядок хуков: пусто → данные → пусто', () => {
    const consoleError = vi.spyOn(console, 'error');

    const gantt = render(<GanttChart tasks={[]} />);
    gantt.rerender(<GanttChart tasks={[task]} />);
    expect(screen.getByTestId('top-scrollbar')).toBeInTheDocument();
    gantt.rerender(<GanttChart tasks={[]} />);
    expect(screen.getByText(/Нет задач с датами/)).toBeInTheDocument();
    expect(screen.queryByTestId('top-scrollbar')).toBeNull();
    gantt.unmount();

    const resources = render(<ResourceGantt resources={[]} rangeFrom="2026-11-01" rangeTo="2026-11-30" />);
    resources.rerender(<ResourceGantt resources={[resource]} rangeFrom="2026-11-01" rangeTo="2026-11-30" />);
    expect(screen.getByTestId('top-scrollbar')).toBeInTheDocument();
    resources.rerender(<ResourceGantt resources={[]} rangeFrom="2026-11-01" rangeTo="2026-11-30" />);
    expect(screen.getByText(/Нет ресурсов с задачами/)).toBeInTheDocument();
    expect(screen.queryByTestId('top-scrollbar')).toBeNull();

    expect(consoleError).not.toHaveBeenCalled();
  });
});
