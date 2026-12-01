/**
 * `/tasks/daily` — «Ежедневка» (волна 4, п.13; спека §2.5 п.4–5, AC-7…AC-11а):
 * строки — сам массив ответа `daily-reports/board` с настоящими полями
 * (`key`, `summary`, `status`, `site_block_name`, `roadmap_name`, объём —
 * `planned_quantity`/`completed_quantity`); «+ Отчёт» выбирает задачу из
 * строк той же сводки и открывает `DailyReportDialog` с датой страницы.
 */
import React from 'react';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { renderWithProviders } from '@/test/renderWithProviders';
import type { DailyReportBoardRow } from '@/types/tasks';

vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn(), info: vi.fn() } }));
vi.mock('@/components/tasks/TasksLayout', () => ({
  TasksLayout: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));

const tasksApi = vi.hoisted(() => ({
  fetchDailyReportBoard: vi.fn(), createDailyReport: vi.fn(), updateDailyReport: vi.fn(),
  deleteDailyReport: vi.fn(), fetchDailyReportRevisions: vi.fn(), fetchTaskDailyReports: vi.fn(),
  fetchTaskVolumes: vi.fn(), fetchTasks: vi.fn(),
}));
vi.mock('@/api/tasks', () => tasksApi);

const api = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), put: vi.fn(), patch: vi.fn(), delete: vi.fn() }));
vi.mock('@/api/client', () => ({ default: api }));

type Permissions = { atLeast: (module: string, level: string) => boolean; can: () => boolean };
const permissions = vi.hoisted(() => vi.fn((): Permissions => ({ atLeast: () => false, can: () => false })));
vi.mock('@/hooks/usePermissions', () => ({ usePermissions: () => permissions() }));
vi.mock('@/hooks/useActiveProfile', () => ({
  useActiveProfile: () => ({ activeProfile: { id: '7' }, isLoggedIn: true }),
}));

import HRDailyReports from '../HRDailyReports';
import { DailyReportDialog } from '@/components/tasks/DailyReportDialog';

function row(over: Partial<DailyReportBoardRow> = {}): DailyReportBoardRow {
  return {
    task_id: 11, key: 'T-11', summary: 'Кладка стен', status: 'in_progress',
    project_name: 'ЖК Нурлы', site_name: 'Объект А', site_block_name: 'Блок 1',
    roadmap_id: 3, roadmap_name: 'Пакет 1', due_date: null,
    volumes: [{
      volume_type_id: 4, volume_type_name: 'Кладка', unit: 'sq_meter',
      planned_quantity: 100, completed_quantity: 40,
    }],
    reports: [],
    ...over,
  };
}

const ROWS: DailyReportBoardRow[] = [
  row(),
  row({
    task_id: 12, key: 'T-12', summary: 'Монтаж окон', status: 'todo',
    site_block_name: 'Блок 2', roadmap_name: 'Пакет 2',
    volumes: [{
      volume_type_id: 5, volume_type_name: 'Окна', unit: 'piece',
      planned_quantity: 20, completed_quantity: 5,
    }],
  }),
];

/** Дата, с которой страница спросила сводку, — «дата страницы». */
const pageDate = () => tasksApi.fetchDailyReportBoard.mock.lastCall?.[0] as string;

const toRu = (iso: string) => iso.split('-').reverse().join('.');

beforeEach(() => {
  vi.clearAllMocks();
  permissions.mockReturnValue({ atLeast: () => false, can: () => false });
  api.get.mockResolvedValue({ data: {} });
  tasksApi.fetchDailyReportBoard.mockResolvedValue(ROWS);
  tasksApi.fetchTaskDailyReports.mockResolvedValue([]);
  tasksApi.fetchTaskVolumes.mockResolvedValue([]);
  tasksApi.createDailyReport.mockResolvedValue({ id: 1 });
});

describe('HRDailyReports', () => {
  it('две строки в двух блоках → две группы, ключ, название, статус, объект/блок/пакет, «сделано / план» с единицей', async () => {
    renderWithProviders(<HRDailyReports />, { route: '/tasks/daily' });
    expect(await screen.findByText('Кладка стен')).toBeInTheDocument();
    expect(screen.getByText('Монтаж окон')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: /ЖК Нурлы \/ Объект А \/ Блок 1/ })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: /ЖК Нурлы \/ Объект А \/ Блок 2/ })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'T-11' })).toHaveAttribute('href', '/tasks/11');
    expect(screen.getByText('В работе')).toBeInTheDocument();
    expect(screen.getByText('К выполнению')).toBeInTheDocument();
    expect(screen.getByText('Объект А / Блок 1 / Пакет 1')).toBeInTheDocument();
    expect(screen.getByText('40 / 100 м²')).toBeInTheDocument();
    expect(screen.getByText('5 / 20 шт')).toBeInTheDocument();
  });

  it('поиск по ключу и названию, фильтр участка; подача из строки — createDailyReport с датой страницы', async () => {
    const user = userEvent.setup();
    renderWithProviders(<HRDailyReports />, { route: '/tasks/daily' });
    await screen.findByText('Кладка стен');
    const search = screen.getByPlaceholderText(/Поиск по номеру/);

    await user.type(search, 't-12');
    expect(screen.queryByText('Кладка стен')).not.toBeInTheDocument();
    expect(screen.getByText('Монтаж окон')).toBeInTheDocument();
    await user.clear(search);
    await user.type(search, 'кладка');
    expect(screen.getByText('Кладка стен')).toBeInTheDocument();
    expect(screen.queryByText('Монтаж окон')).not.toBeInTheDocument();
    await user.clear(search);

    const place = screen.getAllByRole('combobox').find((el) => el.textContent?.includes('Все участки'));
    await user.click(place as HTMLElement);
    await user.click(await screen.findByRole('option', { name: 'Объект А / Блок 2' }));
    expect(screen.queryByText('Кладка стен')).not.toBeInTheDocument();
    const card = screen.getByText('Монтаж окон').closest('.rounded-2xl') as HTMLElement;

    await user.type(within(card).getAllByRole('spinbutton')[0], '3');
    await user.click(within(card).getByRole('button', { name: 'Отчитаться' }));
    await waitFor(() => expect(tasksApi.createDailyReport).toHaveBeenCalledWith(
      12, expect.objectContaining({ work_date: pageDate(), quantity: 3 }),
    ));
    expect(tasksApi.createDailyReport.mock.calls[0][1]).not.toHaveProperty('volume_type_id');
  });

  it('пустой ответ — текст пустоты, «+ Отчёт» выключена с подсказкой', async () => {
    tasksApi.fetchDailyReportBoard.mockResolvedValue([]);
    renderWithProviders(<HRDailyReports />, { route: '/tasks/daily' });
    // Текст пустоты — ключ `tasks.dailyReports.boardEmpty` (в словаре он подробнее
    // запасного «…требуется отчитаться на эту дату.» спеки, оба начинаются так).
    expect(await screen.findByText(/^Нет задач, по которым/)).toBeInTheDocument();
    const add = screen.getByRole('button', { name: '+ Отчёт' });
    expect(add).toBeDisabled();
    expect(add).toHaveAttribute('title', 'Нет задач с объёмами, по которым вы отчитываетесь');
  });

  it('«+ Отчёт»: выбор из строк сводки с поиском → DailyReportDialog с датой страницы, fetchTasks не вызван', async () => {
    const user = userEvent.setup();
    renderWithProviders(<HRDailyReports />, { route: '/tasks/daily' });
    await screen.findByText('Кладка стен');
    const first = pageDate();
    // Вчера — дата страницы не совпадает с «сегодня» окна по умолчанию.
    await user.click(screen.getByRole('button', { name: 'Предыдущий день' }));
    await waitFor(() => expect(pageDate()).not.toBe(first));
    await screen.findByText('Кладка стен');
    const date = pageDate();

    await user.click(screen.getByRole('button', { name: '+ Отчёт' }));
    const picker = await screen.findByRole('dialog', { name: 'Выберите задачу для отчёта' });
    expect(within(picker).getAllByRole('button', { name: /T-1[12]/ })).toHaveLength(2);
    await user.type(within(picker).getByRole('textbox'), 'окон');
    expect(within(picker).queryByRole('button', { name: /T-11/ })).not.toBeInTheDocument();
    await user.click(within(picker).getByRole('button', { name: /T-12/ }));

    const dialog = await screen.findByRole('dialog', { name: /Ежедневные отчёты\s*— T-12/ });
    expect(within(dialog).getByPlaceholderText('дд.мм.гггг')).toHaveValue(toRu(date));
    await waitFor(() => expect(tasksApi.fetchTaskDailyReports).toHaveBeenCalledWith(12));
    expect(tasksApi.fetchTaskVolumes).toHaveBeenCalledWith(12);
    expect(tasksApi.fetchTasks).not.toHaveBeenCalled();
  });

  it('окно выбора — ровно строки ответа сводки, сколько бы их ни было', async () => {
    // У администратора сводка отдаёт все задачи компании с объёмами — окно
    // показывает ровно их, своего отбора «только мои» у фронта нет.
    permissions.mockReturnValue({ atLeast: (m: string, l: string) => m === 'tasks' && l === 'admin', can: () => true });
    const many = Array.from({ length: 7 }, (_, i) => row({
      task_id: 100 + i, key: `P-${100 + i}`, summary: `Задача ${i}`,
    }));
    tasksApi.fetchDailyReportBoard.mockResolvedValue(many);
    const user = userEvent.setup();
    renderWithProviders(<HRDailyReports />, { route: '/tasks/daily' });
    await screen.findByText('Задача 0');
    await user.click(screen.getByRole('button', { name: '+ Отчёт' }));
    const picker = await screen.findByRole('dialog', { name: 'Выберите задачу для отчёта' });
    const options = within(picker).getAllByRole('button', { name: /^P-\d+/ });
    expect(options.map((el) => el.textContent?.match(/P-\d+/)?.[0])).toEqual(many.map((r) => r.key));
    expect(tasksApi.fetchTasks).not.toHaveBeenCalled();
  });
});

describe('DailyReportDialog', () => {
  it('DailyReportDialog без defaultWorkDate — сегодня', async () => {
    renderWithProviders(
      <DailyReportDialog taskId={11} taskKey="T-11" open onOpenChange={vi.fn()} />,
    );
    const dialog = await screen.findByRole('dialog', { name: /Ежедневные отчёты\s*— T-11/ });
    expect(within(dialog).getByPlaceholderText('дд.мм.гггг'))
      .toHaveValue(toRu(new Date().toISOString().slice(0, 10)));
    await waitFor(() => expect(tasksApi.fetchTaskDailyReports).toHaveBeenCalledWith(11));
  });
});
