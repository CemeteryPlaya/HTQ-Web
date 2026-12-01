/**
 * Страница доски (этап S1, мастер-план §7.3): колонки с названиями и цветами
 * доски, скрытые не показываются (K-34); «Добавить карточку» — только в
 * колонках, с которых задача может начаться у этого человека
 * (`task_status_initial`); доска отдела — по id из адреса, быстрое
 * добавление ставит задачу в отдел доски; «Настройки» — администратору доски
 * (K-39); невидимая доска — объяснение, а не пустой холст.
 */
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { renderWithProviders } from '@/test/renderWithProviders';
import type { TaskStatus } from '@/types/tasks';

vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn(), info: vi.fn() } }));
vi.mock('@/components/Header', () => ({ Header: () => null }));
const fetchTask = vi.hoisted(() => vi.fn());
const reportsApi = vi.hoisted(() => ({
  fetchTaskDailyReports: vi.fn(), fetchVolumeTypes: vi.fn(), fetchTaskVolumes: vi.fn(),
  setTaskVolumes: vi.fn(), createDailyReport: vi.fn(), updateDailyReport: vi.fn(),
  deleteDailyReport: vi.fn(), fetchDailyReportRevisions: vi.fn(),
}));
vi.mock('@/api/tasks', () => ({ fetchLabels: vi.fn().mockResolvedValue([]), fetchTask, ...reportsApi }));
vi.mock('@/hooks/useActiveProfile', () => ({ useActiveProfile: () => ({ activeProfile: { id: '7' } }) }));

const permissions = vi.hoisted(() => vi.fn());
vi.mock('@/hooks/usePermissions', () => ({ usePermissions: () => permissions() }));

const api = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), put: vi.fn(), patch: vi.fn() }));
vi.mock('@/api/client', () => ({ default: api }));

// Кнопка «+ Общая задача» зовёт общее окно (ревью 30.11, п.11): настоящая
// функция не зовётся — проверяются только подстановки доски.
vi.mock('@/lib/tasks/createTaskDialog', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/tasks/createTaskDialog')>()),
  openCreateTask: vi.fn(),
}));
import { openCreateTask } from '@/lib/tasks/createTaskDialog';

import BoardsPage from '../BoardsPage';
import type { Board } from '../types';

const ORDER: TaskStatus[] = ['backlog', 'todo', 'in_progress', 'in_review', 'blocked', 'done', 'cancelled'];
const TITLES: Partial<Record<TaskStatus, string>> = {
  backlog: 'Постановка задачи', todo: 'Ожидающие исполнения', in_progress: 'Исполнение',
  blocked: 'В ожидании', done: 'Готово',
};
const HIDDEN: TaskStatus[] = ['in_review', 'cancelled'];

function boardResponse(over: Partial<Board['can']> = {}, kind: Board['board']['kind'] = 'personal'): Board {
  const settings = Object.fromEntries(ORDER.map((status) => [status, {
    title: TITLES[status] ?? null, color: status === 'done' ? 'green' : null, hidden: HIDDEN.includes(status),
  }])) as Board['board']['settings']['columns'];
  return {
    board: { kind, id: kind === 'personal' ? null : 7, title: kind === 'personal' ? null : 'ИТ',
      color: null, settings: { columns: settings } },
    columns: ORDER.map((status) => ({
      status, ...settings[status], count: status === 'todo' ? 1 : 0, has_more: false,
      cards: status === 'todo' ? [{
        id: 11, key: 'T-11', summary: 'Подготовить отчёт', status: 'todo', priority: 'medium',
        labels: [], due_date: null, start_date: null, completed_at: null, progress_percent: 0,
        has_description: false,
        counts: { comments: 0, attachments: 0, checklist_done: 0, checklist_total: 0 },
        members: [], project: null, department: null, relation: null, rank: null,
        is_new: true, my_role: 'assignee', can_move: true,
      }] : [],
    })),
    can: { admin: false, reorder: false, create: true, ...over },
  };
}

function serve(board: Board | Error) {
  api.get.mockImplementation((url: string) => {
    if (url === 'tasks/v1/boards') {
      return Promise.resolve({ data: { personal: true, departments: [], projects: [] } });
    }
    if (url.endsWith('access-requests/inbox')) {
      return Promise.resolve({ data: { to_decide: [], mine: [], to_decide_count: 0 } });
    }
    if (url.endsWith('/access-requests')) return Promise.resolve({ data: [] });
    if (url.endsWith('/feed')) return Promise.resolve({ data: { items: [], next_before: null } });
    // Шапка доски отдела и проекта читает кнопки доски (этап S5).
    if (url.endsWith('/automation')) return Promise.resolve({ data: [] });
    return board instanceof Error ? Promise.reject(board) : Promise.resolve({ data: board });
  });
}

function renderAt(route: string) {
  return renderWithProviders(
    <Routes>
      <Route path="/tasks/board" element={<BoardsPage />} />
      <Route path="/tasks/board/department/:id" element={<BoardsPage />} />
      <Route path="/tasks/board/project/:id" element={<BoardsPage />} />
    </Routes>,
    { route },
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  reportsApi.fetchTaskDailyReports.mockResolvedValue([]);
  reportsApi.fetchVolumeTypes.mockResolvedValue([]);
  reportsApi.fetchTaskVolumes.mockResolvedValue([]);
  permissions.mockReturnValue({ atLeast: () => false });
  try { window.localStorage.clear(); } catch { /* jsdom без хранилища */ }
});

describe('BoardsPage', () => {
  it('?card открывает окно карточки поверх доски', async () => {
    serve(boardResponse());
    fetchTask.mockResolvedValue({
      id: 11, key: 'T-11', summary: 'Подготовить отчёт', description: '', status: 'todo',
      priority: 'medium', labels: [], assignees: [], watchers: [], checklists: [],
      start_date: null, due_date: null, can: { comment: true },
    });
    renderAt('/tasks/board?card=11');
    const dialog = await screen.findByRole('dialog');
    expect(await within(dialog).findByText('T-11')).toBeInTheDocument();
    expect(fetchTask).toHaveBeenCalledWith(11);
  });

  it('показывает колонки с названиями доски и прячет скрытые', async () => {
    serve(boardResponse());
    renderAt('/tasks/board');
    expect(await screen.findByText('Ожидающие исполнения')).toBeInTheDocument();
    expect(screen.getByText('Подготовить отчёт')).toBeInTheDocument();
    expect(screen.getByText('Мои задачи')).toBeInTheDocument();
    for (const status of HIDDEN) {
      expect(screen.queryByTestId(`board-column-${status}`)).not.toBeInTheDocument();
    }
    expect(screen.getByTestId('board-column-done')).toBeInTheDocument();
  });

  it('рядовой сотрудник добавляет карточки только в начальные колонки', async () => {
    serve(boardResponse());
    renderAt('/tasks/board');
    await screen.findByText('Ожидающие исполнения');
    expect(within(screen.getByTestId('board-column-backlog')).getByText('Добавить карточку')).toBeInTheDocument();
    expect(within(screen.getByTestId('board-column-todo')).getByText('Добавить карточку')).toBeInTheDocument();
    expect(within(screen.getByTestId('board-column-in_progress')).queryByText('Добавить карточку'))
      .not.toBeInTheDocument();
    // Вид «Таблица» — реестр администратора задач (этап S6, F-01).
    expect(screen.queryByRole('navigation', { name: 'Вид раздела «Задачи»' })).not.toBeInTheDocument();
  });

  it('администратор задач добавляет карточки в любой видимой колонке', async () => {
    permissions.mockReturnValue({ atLeast: (module: string, level: string) => module === 'tasks' && level === 'admin' });
    serve(boardResponse());
    renderAt('/tasks/board');
    await screen.findByText('Ожидающие исполнения');
    expect(screen.getAllByText('Добавить карточку')).toHaveLength(5);
    expect(screen.getByRole('navigation', { name: 'Вид раздела «Задачи»' })).toBeInTheDocument();
  });

  it('доска отдела берётся по id из адреса, новая карточка встаёт в отдел доски', async () => {
    serve(boardResponse({}, 'department'));
    api.post.mockResolvedValue({ data: { id: 12 } });
    renderAt('/tasks/board/department/7');
    await screen.findByText('Ожидающие исполнения');
    expect(api.get).toHaveBeenCalledWith('tasks/v1/boards/departments/7', expect.anything());

    const todo = screen.getByTestId('board-column-todo');
    await userEvent.click(within(todo).getByText('Добавить карточку'));
    await userEvent.type(within(todo).getByPlaceholderText('Введите название задачи'), 'Новая задача{Enter}');

    await waitFor(() => expect(api.post).toHaveBeenCalledWith('tasks/v1/tasks/', {
      summary: 'Новая задача', status: 'todo', department_id: 7,
      board: { kind: 'department', id: 7 },
    }));
  });

  it('«Настройки» — только у администратора доски', async () => {
    serve(boardResponse());
    const view = renderAt('/tasks/board');
    await screen.findByText('Ожидающие исполнения');
    expect(screen.queryByRole('button', { name: /Настройки/ })).not.toBeInTheDocument();
    view.unmount();

    serve(boardResponse({ admin: true }));
    renderAt('/tasks/board');
    await screen.findByText('Ожидающие исполнения');
    expect(screen.getByRole('button', { name: /Настройки/ })).toBeInTheDocument();
  });

  it('невидимая доска объясняется, а не показывается пустой', async () => {
    serve(Object.assign(new Error('404'), { response: { status: 404, data: { detail: 'Board not found' } } }));
    renderAt('/tasks/board/project/3');
    expect(await screen.findByText('Доски нет или она вам не видна')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'К моей доске' })).toHaveAttribute('href', '/tasks/board');
  });

  describe('«+ Общая задача»', () => {
    const createButton = () => screen.findByRole('button', { name: /Общая задача/ });

    it('доска отдела с can.create подставляет отдел', async () => {
      const board = boardResponse({ create: true }, 'department');
      serve({ ...board, board: { ...board.board, id: 5 } });
      renderAt('/tasks/board/department/5');
      await userEvent.click(await createButton());
      expect(openCreateTask).toHaveBeenCalledWith({ department: 5 });
    });

    it('доска отдела: пока доска не загрузилась, кнопка неактивна', async () => {
      // До ответа доски неизвестно, можно ли ставить задачи в отдел, и окно
      // ушло бы «как Ctrl+K» — без отдела, хотя человек на доске отдела.
      const board = boardResponse({ create: true }, 'department');
      let release!: () => void;
      serve({ ...board, board: { ...board.board, id: 5 } });
      const served = api.get.getMockImplementation()!;
      api.get.mockImplementation((url: string, config?: unknown) => (url === 'tasks/v1/boards/departments/5'
        ? new Promise((resolve) => { release = () => resolve(served(url, config)); })
        : served(url, config)));
      renderAt('/tasks/board/department/5');
      const button = await createButton();
      expect(button).toBeDisabled();
      expect(openCreateTask).not.toHaveBeenCalled();

      release();
      await waitFor(() => expect(button).toBeEnabled());
      await userEvent.click(button);
      expect(openCreateTask).toHaveBeenCalledWith({ department: 5 });
    });

    it('без can.create — без отдела', async () => {
      const board = boardResponse({ create: false }, 'department');
      serve({ ...board, board: { ...board.board, id: 5 } });
      renderAt('/tasks/board/department/5');
      await screen.findByText('Ожидающие исполнения');
      await userEvent.click(await createButton());
      expect(openCreateTask).toHaveBeenCalledWith();
    });

    it('доска проекта подставляет проект', async () => {
      const board = boardResponse({}, 'project');
      serve({ ...board, board: { ...board.board, id: 9 } });
      renderAt('/tasks/board/project/9');
      await screen.findByText('Ожидающие исполнения');
      await userEvent.click(await createButton());
      expect(openCreateTask).toHaveBeenCalledWith({ project: 9 });
    });

    it('личная — без подстановок', async () => {
      serve(boardResponse());
      renderAt('/tasks/board');
      await screen.findByText('Ожидающие исполнения');
      await userEvent.click(await createButton());
      expect(openCreateTask).toHaveBeenCalledWith();
    });
  });
});
