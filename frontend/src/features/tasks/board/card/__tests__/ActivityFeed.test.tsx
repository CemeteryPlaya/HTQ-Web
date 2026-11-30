/**
 * Лента окна задачи: аватар автора события — в карточке человека (ревью
 * 30.11, п.10; спека волны 1 §2.5 п.12, AC-15а). У записи автоматизации
 * автора нет — нет и карточки. Сама карточка — заглушка: её поведение
 * проверяет `components/people/__tests__/PersonHoverCard.test.tsx`.
 */
import type { ReactNode } from 'react';
import { render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { ActivityFeed } from '../ActivityFeed';
import type { FeedEntry } from '../types';

const state = vi.hoisted(() => ({ items: [] as unknown[], cards: [] as Array<{ userId: number; name?: string | null }> }));

vi.mock('../hooks', () => ({
  useTaskFeed: () => ({
    data: { pages: [{ items: state.items, next_before: null }] },
    isLoading: false, isError: false, hasNextPage: false, isFetchingNextPage: false, fetchNextPage: vi.fn(),
  }),
  useAddComment: () => ({ mutateAsync: vi.fn(), isPending: false }),
}));

vi.mock('@/components/people/PersonHoverCard', () => ({
  PersonHoverCard: ({ userId, name, children }: { userId: number; name?: string | null; children: ReactNode }) => {
    state.cards.push({ userId, name });
    return <span data-testid="person-card">{children}</span>;
  },
}));

const comment = (actor: FeedEntry['actor']): FeedEntry => ({
  kind: 'comment', id: 1, created_at: '2026-11-30T10:00:00Z', updated_at: '2026-11-30T10:00:00Z',
  actor, body: 'Проверил акты', automation: actor ? null : { id: 9, name: 'Напоминание' },
});

function renderFeed(items: FeedEntry[]) {
  state.items = items;
  state.cards = [];
  return render(<ActivityFeed taskId={5} canComment={false} />);
}

describe('ActivityFeed', () => {
  it('аватар автора события — в карточке человека', () => {
    renderFeed([comment({ id: 3, name: 'Петров Пётр', avatar_url: null })]);
    const card = screen.getByTestId('person-card');
    // Внутри карточки — аватар (инициалы), имя рядом остаётся обычным текстом.
    expect(within(card).getByText('ПП')).toBeInTheDocument();
    expect(card).not.toHaveTextContent('Петров Пётр');
    expect(screen.getByText('Петров Пётр')).toBeInTheDocument();
    expect(state.cards).toEqual([{ userId: 3, name: 'Петров Пётр' }]);
  });

  it('у записи автоматизации карточки нет', () => {
    renderFeed([comment(null)]);
    expect(screen.queryByTestId('person-card')).toBeNull();
    expect(screen.getByText('Автоматизация «Напоминание»')).toBeInTheDocument();
  });
});
