/**
 * Шапка доски: кнопка «+ Общая задача» (ревью 30.11, п.11; спека волны 1 §2.6
 * п.5, AC-4) открывает общее окно создания — то же, что Ctrl+K. Стоит перед
 * «Запросами».
 */
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

import { renderWithProviders } from '@/test/renderWithProviders';

vi.mock('../BoardSwitcher', () => ({ BoardSwitcher: () => null }));

import { BoardHeader } from '../BoardHeader';

describe('BoardHeader', () => {
  it('«Общая задача» вызывает onCreateTask и стоит до «Запросов»', async () => {
    const onCreateTask = vi.fn();
    const user = userEvent.setup();
    renderWithProviders(
      <BoardHeader boardKey={{ kind: 'personal' }} title="" activeFilters={0} hiddenColumns={0}
        canAdmin={false} showViews={false} onOpenFilter={vi.fn()} onResetFilter={vi.fn()}
        onOpenSettings={vi.fn()} onToggleNotifications={vi.fn()} requestsCount={0}
        onOpenRequests={vi.fn()} onCreateTask={onCreateTask} />,
    );
    const create = screen.getByRole('button', { name: /Общая задача/ });
    const requests = screen.getByRole('button', { name: /Запросы/ });
    await user.click(create);
    expect(onCreateTask).toHaveBeenCalledTimes(1);
    expect(create.compareDocumentPosition(requests) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('createTaskDisabled — кнопка неактивна и не зовёт onCreateTask', async () => {
    const onCreateTask = vi.fn();
    const user = userEvent.setup();
    renderWithProviders(
      <BoardHeader boardKey={{ kind: 'department', id: 5 }} title="" activeFilters={0} hiddenColumns={0}
        canAdmin={false} showViews={false} onOpenFilter={vi.fn()} onResetFilter={vi.fn()}
        onOpenSettings={vi.fn()} onToggleNotifications={vi.fn()} requestsCount={0}
        onOpenRequests={vi.fn()} onCreateTask={onCreateTask} createTaskDisabled />,
    );
    const create = screen.getByRole('button', { name: /Общая задача/ });
    expect(create).toBeDisabled();
    await user.click(create);
    expect(onCreateTask).not.toHaveBeenCalled();
  });
});
