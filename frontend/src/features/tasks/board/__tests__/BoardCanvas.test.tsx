/**
 * Холст доски и верхняя полоса прокрутки (ревью 30.11, п.8; спека волны 1
 * §2.4 AC-9). В jsdom `scrollWidth === clientWidth === 0`, и настоящая полоса
 * вернула бы `null` — проверка прошла бы вхолостую при любом месте вставки.
 * Поэтому `TopScrollbar` — заглушка: всегда рисуется и запоминает `target`.
 *
 * Главное: полоса — СОСЕД холста, а не предок колонок. `@hello-pangea/dnd` не
 * терпит вложенных прокруток (BoardColumn.test.tsx), обёртка с прокруткой
 * вокруг холста сломала бы перенос между колонками.
 */
import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { BoardCanvas, type BoardCanvasProps } from '../BoardCanvas';
import type { Board, BoardColumn } from '../types';

const scrollbar = vi.hoisted(() => ({ target: null as HTMLElement | null }));

vi.mock('@/components/ui/dual-scroll', () => ({
  TopScrollbar: ({ target }: { target: HTMLElement | null }) => {
    scrollbar.target = target;
    return <div data-testid="top-scrollbar" />;
  },
}));

const column = (status: BoardColumn['status'], title: string): BoardColumn => ({
  status, title, color: null, hidden: false, count: 0, has_more: false, cards: [],
});

const board: Board = {
  board: { kind: 'personal', id: null, title: null, color: null, settings: { columns: {} as Board['board']['settings']['columns'] } },
  columns: [column('backlog', 'Постановка'), column('todo', 'К работе'), column('in_progress', 'В работе')],
  can: { admin: false, reorder: false, create: true },
};

function renderCanvas() {
  const props: BoardCanvasProps = {
    board, storageKey: 'test', onMove: vi.fn(), onOpenCard: vi.fn(), onQuickEdit: vi.fn(),
    onAdd: vi.fn(), addPending: false, canCreateIn: () => false, onSetColumn: vi.fn(), onLoadMore: vi.fn(),
  };
  return render(<BoardCanvas {...props} />);
}

describe('BoardCanvas', () => {
  it('верхняя полоса — сосед холста, а не предок колонок', () => {
    renderCanvas();
    const firstColumn = screen.getByTestId('board-column-backlog');
    const canvas = scrollbar.target;
    expect(canvas).not.toBeNull();
    expect(canvas!.contains(firstColumn)).toBe(true);
    expect(canvas!.contains(screen.getByTestId('board-column-in_progress'))).toBe(true);

    const bar = screen.getByTestId('top-scrollbar');
    expect(canvas!.previousElementSibling).toBe(bar);
    expect(bar.contains(firstColumn)).toBe(false);

    expect(canvas!.parentElement).toHaveClass('flex', 'h-full', 'min-h-0', 'flex-col');
    expect(canvas).toHaveClass('min-h-0', 'flex-1', 'overflow-auto');
    expect(canvas).not.toHaveClass('h-full');
  });
});
