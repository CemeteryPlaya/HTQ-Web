/**
 * Палитра поиска (H-07): найденное показывается, даже если часть источников
 * упала, а сбой помечен строкой «часть результатов недоступна» — пустая
 * категория не выдаёт себя за «ничего не нашлось».
 */
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { renderWithProviders } from '@/test/renderWithProviders';

const globalSearchWithStatus = vi.hoisted(() => vi.fn());
vi.mock('@/api/search', () => ({ globalSearchWithStatus }));

import { GlobalSearch } from '../GlobalSearch';

describe('GlobalSearch', () => {
  beforeEach(() => {
    globalSearchWithStatus.mockReset();
    if (!Element.prototype.scrollIntoView) Element.prototype.scrollIntoView = () => {};
  });

  it('показывает найденное и помечает упавший источник', async () => {
    globalSearchWithStatus.mockResolvedValue({
      items: [{ id: 'task-18', category: 'task', title: 'Смонтировать щит', subtitle: 'TASK-18', href: '/tasks/18' }],
      failed: ['news'],
    });
    renderWithProviders(<GlobalSearch open onOpenChange={() => {}} />);

    await userEvent.type(screen.getByRole('combobox'), 'Смонтировать');

    expect(await screen.findByText('Смонтировать щит')).toBeInTheDocument();
    expect(await screen.findByTestId('global-search-partial'))
      .toHaveTextContent('Часть результатов недоступна: Новости. Повторите поиск позже.');
    expect(screen.queryByText('Ничего не найдено')).not.toBeInTheDocument();
  });

  it('без сбоев пометки нет', async () => {
    globalSearchWithStatus.mockResolvedValue({ items: [], failed: [] });
    renderWithProviders(<GlobalSearch open onOpenChange={() => {}} />);

    await userEvent.type(screen.getByRole('combobox'), 'zz');

    expect(await screen.findByText('Ничего не найдено')).toBeInTheDocument();
    expect(screen.queryByTestId('global-search-partial')).not.toBeInTheDocument();
  });
});
