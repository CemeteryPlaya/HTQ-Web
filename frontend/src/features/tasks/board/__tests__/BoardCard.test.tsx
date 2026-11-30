/**
 * Карточка на доске (этап S1): название, метки, участники, кружок
 * «выполнено» — только если задачу можно вести и схема пускает в «Готово»,
 * карандаш быстрой правки не открывает карточку.
 */
import { act, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { BoardCard } from '../BoardCard';
import type { BoardCard as Card } from '../types';

const base: Card = {
  id: 7, key: 'T-7', summary: 'Согласовать смету', status: 'in_progress', priority: 'medium',
  labels: [{ id: 1, name: 'Протокол', color: '#61bd4f' }],
  due_date: null, start_date: null, completed_at: null, progress_percent: 0, has_description: true,
  counts: { comments: 2, attachments: 0, checklist_done: 0, checklist_total: 0 },
  members: [1, 2, 3, 4, 5, 6].map((id) => ({
    user_id: id, role: id === 1 ? 'primary' : 'collaborator', name: `Сотрудник ${id}`, avatar_url: null,
  })),
  project: null, department: null, relation: null, rank: 'V', is_new: false, my_role: null,
  can_move: true,
};

function renderCard(card: Partial<Card> = {}) {
  const handlers = { onOpen: vi.fn(), onQuickEdit: vi.fn(), onComplete: vi.fn(), onToggleLabels: vi.fn() };
  render(<BoardCard card={{ ...base, ...card }} labelsExpanded={false} {...handlers} />);
  return handlers;
}

describe('BoardCard', () => {
  it('показывает название, четыре аватара и счётчик остальных', () => {
    renderCard();
    expect(screen.getByText('Согласовать смету')).toBeInTheDocument();
    expect(screen.getByText('+2')).toBeInTheDocument();
  });

  it('кружок «выполнено» — у задачи, которую можно вести и закрыть по схеме', async () => {
    const { onComplete, onOpen } = renderCard();
    await userEvent.click(screen.getByRole('button', { name: 'Отметить выполненной' }));
    expect(onComplete).toHaveBeenCalledWith(expect.objectContaining({ id: 7 }));
    expect(onOpen).not.toHaveBeenCalled();
  });

  it('без права вести задачу или без перехода в «Готово» кружка нет', () => {
    renderCard({ can_move: false });
    expect(screen.queryByRole('button', { name: 'Отметить выполненной' })).not.toBeInTheDocument();
  });

  it('из «Бэклога» сразу в «Готово» не закрыть', () => {
    renderCard({ status: 'backlog' });
    expect(screen.queryByRole('button', { name: 'Отметить выполненной' })).not.toBeInTheDocument();
  });

  it('свои поля «на карточке» — значками: вариант, флажок, дата, число, текст', () => {
    renderCard({ fields: [
      { id: 1, name: 'Этап', type: 'list', value: 'b2', option: { id: 'b2', name: 'Стройка', color: 'orange' } },
      { id: 2, name: 'Срочно', type: 'checkbox', value: true, option: null },
      { id: 3, name: 'Взята в работу', type: 'date', value: '2031-10-26', option: null },
      { id: 4, name: 'Объём', type: 'number', value: '1234.5', option: null },
      { id: 5, name: 'Причина', type: 'text', value: 'Ждём смету', option: null },
    ] });
    expect(screen.getByText('Стройка')).toBeInTheDocument();
    expect(screen.getByText('Срочно')).toBeInTheDocument();
    expect(screen.getByText('Взята в работу: 26 окт. 2031')).toBeInTheDocument();
    expect(screen.getByText(/^Объём: 1\s234,5$/)).toBeInTheDocument();
    expect(screen.getByText('Причина: Ждём смету')).toBeInTheDocument();
  });

  it('карандаш открывает быструю правку, а не карточку', async () => {
    const { onQuickEdit, onOpen } = renderCard();
    await userEvent.click(screen.getByRole('button', { name: 'Быстрая правка' }));
    expect(onQuickEdit).toHaveBeenCalledTimes(1);
    expect(onOpen).not.toHaveBeenCalled();
  });

  it('обычный приоритет на карточке не пишется', () => {
    renderCard({ priority: 'medium' });
    expect(screen.queryByTitle(/^Приоритет/)).not.toBeInTheDocument();
  });

  it('высокий приоритет виден на карточке одним словом, «Приоритет» — в подсказке', () => {
    renderCard({ priority: 'high' });
    const badge = screen.getByTitle('Приоритет: Высокий');
    expect(badge).toHaveTextContent(/^Высокий$/);
  });

  it('клик по карточке открывает её', async () => {
    const { onOpen } = renderCard();
    await userEvent.click(screen.getByText('Согласовать смету'));
    expect(onOpen).toHaveBeenCalledWith(expect.objectContaining({ id: 7 }));
  });

  it('у отдела-отправителя — пометка, куда задача отправлена', () => {
    renderCard({ relation: 'sent', department: { id: 12, name: 'Отдел снабжения' } });
    expect(screen.getByText('Отправлено в «Отдел снабжения»')).toBeInTheDocument();
  });

  it('у своей задачи отдела пометки «отправлено» нет', () => {
    renderCard({ relation: 'own', department: { id: 12, name: 'Отдел снабжения' } });
    expect(screen.queryByText(/Отправлено/)).not.toBeInTheDocument();
  });

  // Карточка человека на аватаре (ревью 30.11, п.10). Всё — на ГОЛОМ render():
  // хуки данных карточки живут только в её открытом содержимом.
  describe('карточка человека', () => {
    afterEach(() => { vi.useRealTimers(); });

    const ivanov = [{ user_id: 1, role: 'primary' as const, name: 'Иванов', avatar_url: null }];

    it('у аватара участника нет title, имя — sr-only', () => {
      renderCard({ members: ivanov });
      const name = screen.getByText('Иванов');
      expect(name).toHaveClass('sr-only');
      const wrapper = name.closest('.ring-board-card');
      expect(wrapper).not.toBeNull();
      expect(wrapper).not.toHaveAttribute('title');
      expect(screen.queryByTitle('Иванов')).not.toBeInTheDocument();
    });

    it('при перетаскивании карточка человека не открывается', async () => {
      vi.useFakeTimers();
      const handlers = { onOpen: vi.fn(), onQuickEdit: vi.fn(), onComplete: vi.fn(), onToggleLabels: vi.fn() };
      render(<BoardCard card={{ ...base, members: ivanov }} labelsExpanded={false} dragging {...handlers} />);
      fireEvent.pointerOver(screen.getByText('Иванов'), { pointerType: 'mouse' });
      await act(async () => { await vi.advanceTimersByTimeAsync(400); });
      expect(document.querySelector('[data-radix-popper-content-wrapper]')).toBeNull();
      expect(screen.getAllByText('Иванов')).toHaveLength(1);
    });
  });
});
