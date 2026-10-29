/**
 * Отметка «просмотрено» со страницы `/tasks/:id` (канбан K2.5, спека S2-30).
 *
 * `TaskDetailRouter` — одно место для обеих страниц задачи (сотрудника и
 * администратора), поэтому `markTaskSeen` зовётся здесь: один раз на `id` из
 * адреса — и в `<React.StrictMode>`, где эффект запускается дважды, — без
 * условия «я исполнитель» (сервер сам ничего не делает, если строки нет).
 * Признак второстепенный: ошибка сервера не всплывает и тостом не
 * показывается.
 */
import React from 'react';
import { act, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes, useNavigate } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { renderWithProviders } from '@/test/renderWithProviders';

const markTaskSeen = vi.hoisted(() => vi.fn());
vi.mock('@/api/tasks', () => ({
  markTaskSeen: (id: number | string) => markTaskSeen(id),
}));

const profileState = vi.hoisted(() => ({ isLoading: false }));
vi.mock('@/hooks/useActiveProfile', () => ({
  useActiveProfile: () => ({ activeProfile: null, isLoading: profileState.isLoading }),
}));
const permState = vi.hoisted(() => ({ isLoading: false, companyArchived: false }));
vi.mock('@/hooks/usePermissions', () => ({
  usePermissions: () => ({ atLeast: () => true, ...permState }),
}));
vi.mock('@/pages/hr/HRTaskDetail', () => ({ default: () => <div>Карточка задачи</div> }));
vi.mock('@/pages/hr/EmployeeTaskDetail', () => ({ default: () => <div>Задача сотрудника</div> }));

import { TaskDetailRouter } from '../TaskDetailRouter';

const GoTo: React.FC<{ to: string }> = ({ to }) => {
  const navigate = useNavigate();
  return <button type="button" onClick={() => navigate(to)}>перейти</button>;
};

// Новый элемент на каждый вызов: `rerender` с прежним React пропустил бы.
const makePage = () => (
  <>
    <Routes><Route path="/tasks/:id" element={<TaskDetailRouter />} /></Routes>
    <GoTo to="/tasks/43" />
  </>
);
const page = makePage();

beforeEach(() => {
  markTaskSeen.mockReset();
  markTaskSeen.mockResolvedValue(undefined);
  profileState.isLoading = false;
  permState.isLoading = false;
  permState.companyArchived = false;
});

describe('TaskDetailRouter — отметка «просмотрено»', () => {
  it('зовёт markTaskSeen один раз для id из адреса', async () => {
    renderWithProviders(page, { route: '/tasks/42' });
    expect(await screen.findByText('Карточка задачи')).toBeInTheDocument();
    await waitFor(() => expect(markTaskSeen).toHaveBeenCalledTimes(1));
    expect(markTaskSeen).toHaveBeenCalledWith('42');
  });

  it('в StrictMode — тоже один раз', async () => {
    renderWithProviders(<React.StrictMode>{page}</React.StrictMode>, { route: '/tasks/42' });
    expect(await screen.findByText('Карточка задачи')).toBeInTheDocument();
    await waitFor(() => expect(markTaskSeen).toHaveBeenCalled());
    expect(markTaskSeen).toHaveBeenCalledTimes(1);
  });

  it('зовёт и пока профиль грузится — признак не зависит от вида страницы', async () => {
    profileState.isLoading = true;
    renderWithProviders(page, { route: '/tasks/42' });
    await waitFor(() => expect(markTaskSeen).toHaveBeenCalledWith('42'));
  });

  it('в архивной компании не зовёт — запись там отвергается 403 с тостом', async () => {
    permState.companyArchived = true;
    renderWithProviders(page, { route: '/tasks/42' });
    expect(await screen.findByText('Карточка задачи')).toBeInTheDocument();
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(markTaskSeen).not.toHaveBeenCalled();
  });

  it('ждёт загрузки прав: архив ещё не известен — не зовёт', async () => {
    permState.isLoading = true;
    const { rerender } = renderWithProviders(page, { route: '/tasks/42' });
    expect(await screen.findByText('Карточка задачи')).toBeInTheDocument();
    expect(markTaskSeen).not.toHaveBeenCalled();
    permState.isLoading = false;
    rerender(makePage());
    await waitFor(() => expect(markTaskSeen).toHaveBeenCalledTimes(1));
  });

  it('новый id в адресе — новый вызов', async () => {
    renderWithProviders(<React.StrictMode>{page}</React.StrictMode>, { route: '/tasks/42' });
    await waitFor(() => expect(markTaskSeen).toHaveBeenCalledTimes(1));
    await userEvent.click(screen.getByRole('button', { name: 'перейти' }));
    await waitFor(() => expect(markTaskSeen).toHaveBeenCalledTimes(2));
    expect(markTaskSeen).toHaveBeenLastCalledWith('43');
  });

  describe('ошибка сервера', () => {
    const unhandled = vi.fn();
    beforeEach(() => {
      process.on('unhandledRejection', unhandled);
    });
    afterEach(() => {
      process.off('unhandledRejection', unhandled);
      unhandled.mockReset();
    });

    it('отклонённый промис не даёт необработанной ошибки', async () => {
      markTaskSeen.mockRejectedValue(new Error('500'));
      renderWithProviders(page, { route: '/tasks/42' });
      expect(await screen.findByText('Карточка задачи')).toBeInTheDocument();
      await waitFor(() => expect(markTaskSeen).toHaveBeenCalledTimes(1));
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
      expect(unhandled).not.toHaveBeenCalled();
    });
  });
});
