/**
 * Блок «Мои задачи» в профиле (K-27, этап S6): счётчики открытых колонок и
 * просроченные, «Новые» с точкой и «Ближайшие»; клик ведёт на личную доску с
 * окном карточки; без права на задачи и при выключенном модуле запроса нет;
 * пустое состояние; открытие карточки («просмотрено») убирает её из новых.
 */
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes, useLocation } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { renderWithProviders } from '@/test/renderWithProviders';

const access = vi.hoisted(() => ({ tasks: true, loading: false }));
vi.mock('@/hooks/usePermissions', () => ({
  usePermissions: () => ({
    isLoading: access.loading,
    atLeast: (module: string) => module === 'tasks' && access.tasks,
  }),
}));
const services = vi.hoisted(() => ({ tasks: true, loaded: true }));
vi.mock('@/hooks/useServiceStatus', () => ({
  useServiceStatus: () => ({
    loaded: services.loaded,
    isDisabled: (name: string) => name === 'tasks' && !services.tasks,
  }),
}));
const api = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }));
vi.mock('@/api/client', () => ({ default: api }));

import { useMarkSeen } from '../hooks/useBoard';
import { ProfileTasksWidget } from '../profile/ProfileTasksWidget';
import type { BoardCard, PersonalSummary } from '../types';

const SUMMARY_URL = 'tasks/v1/boards/personal/summary';

function card(over: Partial<BoardCard>): BoardCard {
  return {
    id: 1, key: 'TASK-1', summary: 'Задача', status: 'todo', priority: 'medium', labels: [],
    due_date: null, start_date: null, completed_at: null, progress_percent: 0, has_description: false,
    counts: { comments: 0, attachments: 0, checklist_done: 0, checklist_total: 0 }, members: [],
    project: null, department: null, relation: null, rank: null, is_new: false, my_role: 'assignee',
    can_move: true, ...over,
  };
}

function summary(over: Partial<PersonalSummary> = {}): PersonalSummary {
  return {
    new: [card({ id: 501, key: 'TASK-501', summary: 'Сверить счёт', is_new: true,
      labels: [{ id: 3, name: 'Срочно', color: '#e11d48' }] })],
    new_count: 3,
    upcoming: [card({ id: 7, key: 'TASK-7', summary: 'Отчёт за неделю', status: 'in_progress',
      due_date: '2020-01-10', counts: { comments: 0, attachments: 0, checklist_done: 1, checklist_total: 2 } })],
    columns: [
      { status: 'backlog', count: 0 }, { status: 'todo', count: 4 }, { status: 'in_progress', count: 2 },
      { status: 'in_review', count: 0 }, { status: 'blocked', count: 1 }, { status: 'done', count: 9 },
      { status: 'cancelled', count: 0 },
    ],
    overdue_count: 2,
    ...over,
  };
}

function BoardProbe() {
  const location = useLocation();
  return <p>board{location.search}</p>;
}

function renderWidget(extra: React.ReactNode = null) {
  return renderWithProviders(
    <Routes>
      <Route path="/myprofile" element={<><ProfileTasksWidget />{extra}</>} />
      <Route path="/tasks/board" element={<BoardProbe />} />
    </Routes>,
    { route: '/myprofile' },
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  Object.assign(access, { tasks: true, loading: false });
  Object.assign(services, { tasks: true, loaded: true });
});

describe('ProfileTasksWidget', () => {
  it('счётчики, новые и ближайшие; клик — личная доска с окном карточки', async () => {
    api.get.mockResolvedValue({ data: summary() });
    renderWidget();
    const counters = await screen.findByRole('list', { name: 'Задачи по колонкам' });
    expect(counters).toHaveTextContent('К выполнению 4');
    expect(counters).toHaveTextContent('Просрочено 2');
    // «Готово» и пустые колонки в строке не нужны.
    expect(counters).not.toHaveTextContent('Готова');
    expect(screen.getByRole('heading', { name: 'Новые 3' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Новая: Сверить счёт/ })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Отчёт за неделю/ })).toHaveTextContent('1/2');

    await userEvent.click(screen.getByRole('link', { name: /Сверить счёт/ }));
    expect(await screen.findByText('board?card=501')).toBeInTheDocument();
  });

  it('«Открыть мою доску» ведёт на личную доску', async () => {
    api.get.mockResolvedValue({ data: summary() });
    renderWidget();
    expect(await screen.findByRole('link', { name: /Открыть мою доску/ })).toHaveAttribute('href', '/tasks/board');
  });

  it('пустая доска — «Задач нет» и «Создать задачу»', async () => {
    api.get.mockResolvedValue({ data: summary({
      new: [], new_count: 0, upcoming: [], overdue_count: 0,
      columns: summary().columns.map((column) => ({ ...column, count: 0 })),
    }) });
    renderWidget();
    expect(await screen.findByText('Задач нет')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Создать задачу' })).toHaveAttribute('href', '/tasks/board');
  });

  it('без права на задачи блока нет и запроса нет', () => {
    access.tasks = false;
    const { container } = renderWidget();
    expect(container).toBeEmptyDOMElement();
    expect(api.get).not.toHaveBeenCalled();
  });

  it('выключенный у компании модуль — без запроса; до ответа реестра — тоже', () => {
    services.tasks = false;
    const first = renderWidget();
    expect(first.container).toBeEmptyDOMElement();
    first.unmount();
    Object.assign(services, { tasks: true, loaded: false });
    renderWidget();
    expect(api.get).not.toHaveBeenCalled();
  });

  it('сбой сводки прячет блок', async () => {
    api.get.mockRejectedValue(Object.assign(new Error('boom'), { status: 404 }));
    const { container } = renderWidget();
    await waitFor(() => expect(api.get).toHaveBeenCalledWith(SUMMARY_URL));
    await waitFor(() => expect(container).toBeEmptyDOMElement());
  });

  it('открытая карточка («просмотрено») уходит из новых', async () => {
    api.get.mockResolvedValueOnce({ data: summary() })
      .mockResolvedValue({ data: summary({ new: [], new_count: 0 }) });
    api.post.mockResolvedValue({ data: null });
    function Seen() {
      useMarkSeen(501);
      return null;
    }
    const view = renderWidget();
    expect(await screen.findByRole('heading', { name: 'Новые 3' })).toBeInTheDocument();
    view.rerender(
      <Routes>
        <Route path="/myprofile" element={<><ProfileTasksWidget /><Seen /></>} />
      </Routes>,
    );
    await waitFor(() => expect(api.post).toHaveBeenCalledWith('tasks/v1/tasks/501/seen'));
    await waitFor(() => expect(screen.queryByRole('heading', { name: /Новые/ })).not.toBeInTheDocument());
  });
});
