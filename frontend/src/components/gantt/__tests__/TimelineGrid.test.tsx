/**
 * Общий каркас шкалы (волна 3, спека §2.4 п.1, AC-2, AC-3): модель шкалы,
 * положение отрезка и компонент сетки.
 */
import { fireEvent, render, screen } from '@testing-library/react';
import { format } from 'date-fns';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { TimelineGrid, buildTimeline, spanPercent, type TimelineGroup } from '../TimelineGrid';

vi.mock('@/components/ui/dual-scroll', () => ({
  TopScrollbar: () => <div data-testid="top-scrollbar" />,
}));

const d = (iso: string) => new Date(`${iso}T00:00:00`);

const close = (actual: number, expected: number) =>
  expect(Math.abs(actual - expected)).toBeLessThan(1e-6);

afterEach(() => {
  vi.restoreAllMocks();
});

describe('buildTimeline / spanPercent', () => {
  it('год 2026 — 365 дней и 13 делений, последнее на 100', () => {
    const model = buildTimeline('2026-01-01', '2027-01-01');
    expect(model.totalDays).toBe(365);
    expect(model.ticks).toHaveLength(13);
    expect(model.ticks[0].left).toBe(0);
    expect(model.ticks[12].left).toBe(100);
    expect(format(model.ticks[12].date, 'yyyy-MM-dd')).toBe('2027-01-01');
  });

  it('2028 — 366 дней', () => {
    expect(buildTimeline('2028-01-01', '2029-01-01').totalDays).toBe(366);
  });

  it('spanPercent на модели AC-1 даёт шесть пар таблицы', () => {
    const model = buildTimeline('2026-10-15', '2026-12-01');
    expect(model.totalDays).toBe(47);
    const cases: [string, string, number, number][] = [
      ['2026-11-05', '2026-11-10', (21 / 47) * 100, (5 / 47) * 100],
      ['2026-10-10', '2026-10-20', 0, (5 / 47) * 100],
      ['2026-10-01', '2026-10-10', 0, (1 / 47) * 100],
      ['2026-11-05', '2026-11-05', (21 / 47) * 100, 0.6],
      ['2026-11-25', '2026-12-20', (41 / 47) * 100, (6 / 47) * 100],
      // Строка без конца: ResourceGantt берёт e = s.
      ['2026-11-05', '2026-11-05', (21 / 47) * 100, 0.6],
    ];
    for (const [from, to, left, width] of cases) {
      const span = spanPercent(model, d(from), d(to));
      close(span.left, left);
      close(span.width, width);
    }
  });

  it('однодневный отпуск — ширина 0.6', () => {
    const model = buildTimeline('2026-01-01', '2027-01-01');
    expect(spanPercent(model, d('2026-07-01'), d('2026-07-02')).width).toBe(0.6);
  });
});

const groups: TimelineGroup[] = [
  { key: 'g', header: 'Группа', rows: [{ key: 'r1', label: 'Строка 1' }] },
];

function Wrapper({ items, onTrackClick }: { items: TimelineGroup[]; onTrackClick?: (k: string, day: Date) => void }) {
  const model = buildTimeline('2026-01-01', '2027-01-01');
  if (items.length === 0) return <p>Пусто</p>;
  return (
    <TimelineGrid
      model={model} labelWidth={200} labelHeader="Кто" ticks={[]} groups={items}
      renderTrack={() => <div data-timeline-bar="" data-testid="bar" style={{ left: '10%', width: '5%' }} />}
      background={<div data-testid="bg" className="pointer-events-none" />}
      onTrackClick={onTrackClick}
    />
  );
}

describe('TimelineGrid', () => {
  it('переход «пусто → данные» не нарушает порядок хуков', () => {
    const consoleError = vi.spyOn(console, 'error');
    const view = render(<Wrapper items={[]} />);
    view.rerender(<Wrapper items={groups} />);
    expect(screen.getByTestId('top-scrollbar')).toBeInTheDocument();
    view.rerender(<Wrapper items={[]} />);
    expect(screen.getByText('Пусто')).toBeInTheDocument();
    view.rerender(<Wrapper items={groups} />);
    expect(screen.getByText('Строка 1')).toBeInTheDocument();
    expect(consoleError).not.toHaveBeenCalled();
  });

  it('фоновый слой раньше строк; клик по пустому месту — день под курсором, по отрезку — нет', () => {
    const onTrackClick = vi.fn();
    const { container } = render(<Wrapper items={groups} onTrackClick={onTrackClick} />);
    const bg = screen.getByTestId('bg');
    const row = screen.getByText('Строка 1');
    expect(bg.compareDocumentPosition(row) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    const track = container.querySelector('[data-timeline-track="r1"]') as HTMLElement;
    vi.spyOn(track, 'getBoundingClientRect').mockReturnValue(
      { left: 0, top: 0, width: 365, height: 36, right: 365, bottom: 36, x: 0, y: 0, toJSON: () => ({}) } as DOMRect,
    );
    fireEvent.click(track, { clientX: 31.5 });
    expect(onTrackClick).toHaveBeenCalledTimes(1);
    expect(onTrackClick.mock.calls[0][0]).toBe('r1');
    expect(format(onTrackClick.mock.calls[0][1] as Date, 'yyyy-MM-dd')).toBe('2026-02-01');

    fireEvent.click(screen.getByTestId('bar'), { clientX: 40 });
    expect(onTrackClick).toHaveBeenCalledTimes(1);
  });
});
