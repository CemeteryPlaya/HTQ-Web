/**
 * Вид «Таблица» раздела «Задачи» для администратора задач (`HRTasks`,
 * `/tasks/list`, этап S6a): строка открывает окно карточки поверх страницы
 * (`?card=<id>`), как на досках; карандаш ведёт на полную страницу задачи.
 * Своего канбана у страницы больше нет — «Доска» ведёт на доски раздела.
 */
import React from 'react';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { renderWithProviders } from '@/test/renderWithProviders';
import type { Task } from '@/types/tasks';

vi.mock('@/components/tasks/TasksLayout', () => ({
  TasksLayout: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));
vi.mock('@/components/tasks/CreateTaskModal', () => ({ CreateTaskModal: () => null }));
// Окно карточки — своё, с тестами; здесь важен только адрес, который его открывает.
vi.mock('@/features/tasks/board/card/StandaloneCardModal', async () => {
  const { useLocation } = await import('react-router-dom');
  return {
    StandaloneCardModal: () => {
      const location = useLocation();
      return <output aria-label="адрес">{location.pathname + location.search}</output>;
    },
  };
});

const fetchTasks = vi.hoisted(() => vi.fn());
const downloadTasksMspdi = vi.hoisted(() => vi.fn());
vi.mock('@/api/tasks', () => ({
  fetchTasks, downloadTasksMspdi, createTask: vi.fn(), deleteTask: vi.fn(),
  fetchLabels: vi.fn().mockResolvedValue([]), fetchProjects: vi.fn().mockResolvedValue([]),
  fetchSites: vi.fn().mockResolvedValue([]), fetchTaskTypes: vi.fn().mockResolvedValue([]),
  fetchContractors: vi.fn().mockResolvedValue([]),
}));
vi.mock('@/api/hr', () => ({
  fetchDepartments: vi.fn().mockResolvedValue([]), fetchEmployeeUsers: vi.fn().mockResolvedValue([]),
}));

import HRTasks from '../HRTasks';

const TASK = {
  id: 3, key: 'TASK-3', summary: 'Проверить акты', status: 'backlog', priority: 'medium',
  task_type: 'task', labels: [], assignees: [], due_date: null,
} as unknown as Task;

beforeEach(() => {
  vi.clearAllMocks();
  fetchTasks.mockResolvedValue([TASK]);
  downloadTasksMspdi.mockResolvedValue(undefined);
});

describe('HRTasks', () => {
  it('сразу таблица; «Доска» ведёт на доски раздела', async () => {
    renderWithProviders(<HRTasks />, { route: '/tasks/list' });
    expect(await screen.findByText('Проверить акты')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Доска/ })).toHaveAttribute('href', '/tasks/board');
    expect(screen.getByRole('link', { name: /Таблица/ })).toHaveAttribute('aria-current', 'page');
  });

  it('«Показать задачи объекта» (?site_id=) сразу фильтрует таблицу по объекту', async () => {
    renderWithProviders(<HRTasks />, { route: '/tasks/list?site_id=4' });
    expect(await screen.findByText('Проверить акты')).toBeInTheDocument();
    expect(fetchTasks).toHaveBeenCalledWith({ site_id: '4' });
  });

  it('строка таблицы открывает окно, карандаш — страницу задачи', async () => {
    renderWithProviders(<HRTasks />, { route: '/tasks/list' });
    await userEvent.click(await screen.findByText('Проверить акты'));
    expect(screen.getByLabelText('адрес')).toHaveTextContent('/tasks/list?card=3');
    await userEvent.click(screen.getByTitle('Редактировать'));
    expect(screen.getByLabelText('адрес')).toHaveTextContent('/tasks/3');
  });

  // Аватары с карточкой человека, колонка «Автор» и «Тип» внутри «Ключа»
  // (ревью 30.11, п.10; спека волны 1 §2.5 п.11, 11а, AC-15).
  describe('люди в таблице', () => {
    const person = (user_id: number, name: string, role: 'primary' | 'collaborator' = 'collaborator') =>
      ({ user_id, name, role, avatar_url: null });

    /** Ячейка строки задачи в колонке с подписью `label`. */
    async function cellOf(summary: string, label: string): Promise<HTMLTableCellElement> {
      const row = (await screen.findByText(summary)).closest('tr') as HTMLTableRowElement;
      const headers = Array.from(row.closest('table')!.querySelectorAll('thead th'));
      const index = headers.findIndex((th) => th.textContent?.trim() === label);
      expect(index).toBeGreaterThanOrEqual(0);
      return row.cells[index];
    }

    it('не больше 9 колонок и список на телефоне', async () => {
      renderWithProviders(<HRTasks />, { route: '/tasks/list' });
      const table = (await screen.findByText('Проверить акты')).closest('table') as HTMLTableElement;
      expect(table.querySelectorAll('thead th').length).toBeLessThanOrEqual(9);
      await waitFor(() => expect(table.dataset.stack).toBe('on'));
    });

    it('«Тип» — в колонке «Ключ»: иконка и название для экранного чтеца', async () => {
      renderWithProviders(<HRTasks />, { route: '/tasks/list' });
      const cell = await cellOf('Проверить акты', 'Ключ');
      expect(cell).toHaveTextContent('TASK-3');
      const typeName = within(cell).getByText('Задача');
      expect(typeName).toHaveClass('sr-only');
      expect(within(cell).getByTitle('Задача')).toBeInTheDocument();
      expect(screen.queryByRole('columnheader', { name: 'Тип' })).not.toBeInTheDocument();
    });

    it('колонка «Автор»: имя текстом, sm:sr-only', async () => {
      fetchTasks.mockResolvedValue([
        { ...TASK, reporter: 3, reporter_name: 'Петров' },
        { ...TASK, id: 4, key: 'TASK-4', summary: 'Без автора', reporter: null },
      ]);
      renderWithProviders(<HRTasks />, { route: '/tasks/list' });
      const author = await cellOf('Проверить акты', 'Автор');
      expect(within(author).getByText('Петров')).toHaveClass('sm:sr-only');
      // Аватар — триггер карточки человека (Radix ставит ему data-state).
      expect(author.querySelector('[data-state]')).not.toBeNull();

      const none = await cellOf('Без автора', 'Автор');
      expect(none).toHaveTextContent(/^—$/);
      expect(none.querySelector('[data-state]')).toBeNull();
    });

    it('четыре исполнителя — три имени и +1', async () => {
      fetchTasks.mockResolvedValue([{
        ...TASK,
        assignees: [person(1, 'Аханов', 'primary'), person(2, 'Бекова'), person(3, 'Валиев'), person(4, 'Гусев')],
      }]);
      renderWithProviders(<HRTasks />, { route: '/tasks/list' });
      const cell = await cellOf('Проверить акты', 'Исполнитель');
      for (const name of ['Аханов', 'Бекова', 'Валиев']) {
        expect(within(cell).getByText(name)).toHaveClass('sm:sr-only');
      }
      expect(within(cell).queryByText('Гусев')).not.toBeInTheDocument();
      expect(within(cell).getByText('+1')).toBeInTheDocument();
      expect(within(cell).getByText('★')).toBeInTheDocument();
    });

    it('запасной исполнитель и прочерк', async () => {
      fetchTasks.mockResolvedValue([
        { ...TASK, assignees: [], assignee: 5, assignee_name: 'Иванов' },
        { ...TASK, id: 4, key: 'TASK-4', summary: 'Ничья', assignees: [], assignee: null, assignee_name: '' },
      ]);
      renderWithProviders(<HRTasks />, { route: '/tasks/list' });
      const fallback = await cellOf('Проверить акты', 'Исполнитель');
      expect(within(fallback).getByText('Иванов')).toBeInTheDocument();
      expect(fallback.querySelector('[data-state]')).not.toBeNull();
      const none = await cellOf('Ничья', 'Исполнитель');
      expect(none).toHaveTextContent(/^—$/);
    });

    it('data-label ячеек — названия колонок, текст — имена', async () => {
      fetchTasks.mockResolvedValue([{
        ...TASK, reporter: 3, reporter_name: 'Петров',
        assignees: [person(1, 'Аханов', 'primary'), person(2, 'Бекова')],
      }]);
      renderWithProviders(<HRTasks />, { route: '/tasks/list' });
      const assignees = await cellOf('Проверить акты', 'Исполнитель');
      const author = await cellOf('Проверить акты', 'Автор');
      await waitFor(() => expect(assignees.dataset.label).toBe('Исполнитель'));
      expect(author.dataset.label).toBe('Автор');
      expect(assignees.textContent).toContain('Аханов');
      expect(assignees.textContent).toContain('Бекова');
      expect(author.textContent).toContain('Петров');
    });
  });

  // Выгрузка текущего отбора в MS Project (волна 4, п.9; спека §2.4 AC-1…AC-3).
  describe('«Экспорт → MS Project»', () => {
    const exportButton = () => screen.getByRole('button', { name: /MS Project|Выгрузка/ });
    const comboboxWith = (text: string) => {
      const box = screen.getAllByRole('combobox').find((el) => el.textContent?.includes(text));
      expect(box).toBeDefined();
      return box as HTMLElement;
    };

    it('«Экспорт → MS Project» шлёт объект последнего fetchTasks и имя tasks-2026-12-01.xml', async () => {
      vi.setSystemTime(new Date('2026-12-01T12:00:00'));
      try {
        const { fetchProjects } = await import('@/api/tasks');
        vi.mocked(fetchProjects).mockResolvedValueOnce(
          [{ id: 9, name: 'ЖК Нурлы', color: '#123456' }] as never,
        );
        const user = userEvent.setup();
        renderWithProviders(<HRTasks />, { route: '/tasks/list' });
        await screen.findByText('Проверить акты');

        await user.click(comboboxWith('Все статусы'));
        await user.click(await screen.findByRole('option', { name: 'В работе' }));
        await user.click(screen.getByTitle('Фильтры'));
        await user.click(comboboxWith('Все проекты'));
        await user.click(await screen.findByRole('option', { name: 'ЖК Нурлы' }));
        await waitFor(() => expect(fetchTasks).toHaveBeenLastCalledWith({ status: 'in_progress', project: '9' }));

        await user.click(exportButton());
        await waitFor(() => expect(downloadTasksMspdi).toHaveBeenCalledTimes(1));
        expect(downloadTasksMspdi).toHaveBeenCalledWith(fetchTasks.mock.lastCall?.[0], 'tasks-2026-12-01.xml');
        expect(downloadTasksMspdi.mock.calls[0][0]).toEqual({ status: 'in_progress', project: '9' });
      } finally {
        vi.useRealTimers();
      }
    });

    it('во время выгрузки кнопка недоступна, двойной клик — один вызов', async () => {
      let finish: () => void = () => {};
      downloadTasksMspdi.mockImplementationOnce(() => new Promise<void>((resolve) => { finish = resolve; }));
      const user = userEvent.setup();
      renderWithProviders(<HRTasks />, { route: '/tasks/list' });
      await screen.findByText('Проверить акты');
      expect(exportButton()).toHaveAttribute('title', 'Вся выборка по фильтрам — для MS Project (XML)');

      await user.dblClick(exportButton());
      expect(downloadTasksMspdi).toHaveBeenCalledTimes(1);
      expect(exportButton()).toBeDisabled();
      expect(exportButton()).toHaveTextContent('Выгрузка…');

      finish();
      await waitFor(() => expect(exportButton()).toBeEnabled());
      expect(exportButton()).toHaveTextContent('Экспорт → MS Project');
      expect(downloadTasksMspdi).toHaveBeenCalledTimes(1);
    });

    it('разобранная 422 → тост с текстом сервера, кнопка снова доступна', async () => {
      const { toast } = await import('sonner');
      const toastError = vi.spyOn(toast, 'error');
      try {
        const detail = 'В отборе больше 5000 задач — сузьте отбор';
        downloadTasksMspdi.mockRejectedValueOnce({ response: { status: 422, data: { detail } } });
        const user = userEvent.setup();
        renderWithProviders(<HRTasks />, { route: '/tasks/list' });
        await screen.findByText('Проверить акты');

        await user.click(exportButton());
        await waitFor(() => expect(toastError).toHaveBeenCalledWith(detail, undefined));
        await waitFor(() => expect(exportButton()).toBeEnabled());
      } finally {
        toastError.mockRestore();
      }
    });
  });
});
